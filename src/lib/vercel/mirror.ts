import { createHash } from "node:crypto";

/**
 * Deploys a generated vercel.json to a second Vercel project, the "mirror", which proxies to the same origins
 * CloudFront uses. Change the distribution, deploy again, and the mirror's production URL shows the change.
 *
 *  - The token lives only in this deployment's environment (MIRROR_VERCEL_TOKEN) and is never sent to the browser.
 *  - The files deployed are vercel.json and, when a CloudFront Function is carried over, middleware.js and
 *    package.json. They come from the rules engine, never from the model, so the mirror depends on CloudFront alone.
 *  - Deploying is idempotent: when the live production deployment already serves the same files, nothing
 *    is deployed. Pressing the button twice, or calling it on a schedule, costs nothing.
 *  - Vercel's error text is never forwarded: it is mapped to a safe message by status.
 */

const API = "https://api.vercel.com";
/** Vercel project names: lowercase letters, digits, ".", "_" and "-", up to 100 characters. */
export const PROJECT_NAME = /^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$/;
const TEAM = /^[A-Za-z0-9_-]{1,64}$/;
const TIMEOUT_MS = 10_000;
export const DEFAULT_MIRROR_PROJECT = "cloudfront-mirror";

export interface MirrorEnv {
  token?: string;
  /** A team id (team_…) or a team slug. Without it, the token's own scope is used. */
  team?: string;
  project: string;
  /** This tool's own project (VERCEL_PROJECT_ID) and production host (VERCEL_PROJECT_PRODUCTION_URL), so the
   *  mirror can never be pointed at the tool itself: deploying vercel.json alone there would replace the tool. */
  selfProjectId?: string;
  selfHost?: string;
}

export function readMirrorEnv(env: Record<string, string | undefined> = process.env): MirrorEnv {
  const token = env.MIRROR_VERCEL_TOKEN?.trim() || undefined;
  const team = env.MIRROR_VERCEL_TEAM?.trim();
  const project = env.MIRROR_PROJECT?.trim().toLowerCase();
  return {
    token,
    team: team && TEAM.test(team) ? team : undefined,
    project: project && PROJECT_NAME.test(project) ? project : DEFAULT_MIRROR_PROJECT,
    selfProjectId: env.VERCEL_PROJECT_ID?.trim() || undefined,
    selfHost: env.VERCEL_PROJECT_PRODUCTION_URL?.trim().toLowerCase().replace(/^https?:\/\//, "") || undefined,
  };
}

export const mirrorConfigured = (e: MirrorEnv) => Boolean(e.token);

export class MirrorError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "MirrorError";
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface MirrorResult {
  status: "deployed" | "unchanged";
  project: string;
  /** The production address of the mirror project, where the change shows. */
  url: string;
  /** Vercel's page for the new deployment, when one was made. */
  inspectorUrl?: string;
  /** Short fingerprint of the files now served. */
  fingerprint: string;
  /** The files the deployment holds. */
  files: string[];
}

export interface DeployFile {
  path: string;
  content: string;
}

/** Fingerprint of a set of files, independent of their order. */
export function fingerprintOf(files: DeployFile[]): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((x, y) => x.path.localeCompare(y.path))) h.update(f.path).update("\0").update(f.content).update("\0");
  return h.digest("hex").slice(0, 16);
}

/** Only these files are ever deployed. */
const DEPLOYABLE = new Set(["vercel.json", "middleware.js", "package.json"]);

function failure(status: number, step: string): MirrorError {
  if (status === 401 || status === 403) {
    return new MirrorError(`Vercel refused the token while ${step}. Check MIRROR_VERCEL_TOKEN and that it covers the team.`, 502);
  }
  if (status === 429) return new MirrorError("Vercel is rate limiting deployments. Wait a minute and try again.", 429);
  return new MirrorError(`Vercel answered ${status} while ${step}.`, 502);
}

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** A vercel.app host Vercel reports, or undefined. Nothing else is shown as a link. */
const VERCEL_HOST = /^[a-z0-9.-]{1,200}\.vercel\.app$/;
const asVercelUrl = (h: unknown) => {
  const host = str(h)?.replace(/^https:\/\//, "").toLowerCase();
  return host && VERCEL_HOST.test(host) ? `https://${host}` : undefined;
};

export async function deployMirror(a: {
  env: MirrorEnv;
  fetch: FetchLike;
  files: DeployFile[];
  distributionId: string;
}): Promise<MirrorResult> {
  const { env } = a;
  if (!env.token) throw new MirrorError("Deploying to Vercel is not configured in this deployment.", 503);
  if (!a.files.some((f) => f.path === "vercel.json") || a.files.some((f) => !DEPLOYABLE.has(f.path))) {
    throw new MirrorError("Only vercel.json, middleware.js and package.json can be deployed.", 400);
  }
  const paths = a.files.map((f) => f.path);

  const scope = env.team ? (env.team.startsWith("team_") ? `teamId=${env.team}` : `slug=${env.team}`) : "";
  const call = async (method: string, path: string, query: string, body?: unknown) => {
    const q = [query, scope].filter(Boolean).join("&");
    try {
      return await a.fetch(`${API}${path}${q ? `?${q}` : ""}`, {
        method,
        headers: { authorization: `Bearer ${env.token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
    } catch {
      throw new MirrorError("Vercel did not answer in time.", 504);
    }
  };
  const read = async (res: Response) => ((await res.json().catch(() => null)) as unknown) ?? {};

  // 1. The mirror project, created on first use. It has no Git repository and no build: just vercel.json.
  const name = env.project;
  let res = await call("GET", `/v9/projects/${name}`, "");
  if (res.status === 404) {
    res = await call("POST", "/v11/projects", "", { name, framework: null });
    if (!res.ok) throw failure(res.status, "creating the mirror project");
  } else if (!res.ok) {
    throw failure(res.status, "reading the mirror project");
  }
  let project = await read(res);
  const projectId = isObj(project) ? str(project.id) : undefined;
  if (!projectId) throw new MirrorError("Vercel returned no project id.", 502);

  const productionAliases = (p: unknown): string[] => {
    const targets = isObj(p) && isObj(p.targets) && isObj(p.targets.production) ? p.targets.production : undefined;
    const aliases = targets && Array.isArray(targets.alias) ? targets.alias : [];
    return aliases.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase());
  };
  const productionUrl = (p: unknown) => productionAliases(p).map(asVercelUrl).find(Boolean) ?? `https://${name}.vercel.app`;

  // Never deploy over the tool's own project: production would become a bare vercel.json.
  const isSelf =
    (env.selfProjectId !== undefined && projectId === env.selfProjectId) ||
    (env.selfHost !== undefined && productionAliases(project).includes(env.selfHost));
  if (isSelf) {
    throw new MirrorError("MIRROR_PROJECT names this tool's own project. Set it to a project used only for the mirror.", 409);
  }

  const fingerprint = fingerprintOf(a.files);

  // 2. Is production already serving these exact files? A failed look-up just means "deploy".
  const current = await call("GET", "/v6/deployments", `projectId=${projectId}&target=production&state=READY&limit=1`);
  if (current.ok) {
    const body = await read(current);
    const latest = isObj(body) && Array.isArray(body.deployments) ? body.deployments[0] : undefined;
    const meta = isObj(latest) && isObj(latest.meta) ? latest.meta : {};
    if (meta.cfFingerprint === fingerprint) {
      return { status: "unchanged", project: name, url: productionUrl(project), fingerprint, files: paths };
    }
  }

  // 3. Deploy the files to production. With a package.json, Vercel installs @vercel/functions for the middleware.
  res = await call("POST", "/v13/deployments", "skipAutoDetectionConfirmation=1", {
    name,
    project: projectId,
    target: "production",
    files: a.files.map((f) => ({ file: f.path, data: Buffer.from(f.content).toString("base64"), encoding: "base64" })),
    projectSettings: { framework: null, buildCommand: null, installCommand: null, outputDirectory: null },
    meta: { cfDistributionId: a.distributionId, cfFingerprint: fingerprint },
  });
  if (!res.ok) throw failure(res.status, "creating the deployment");
  const dep = await read(res);
  const inspector = isObj(dep) ? str(dep.inspectorUrl) : undefined;

  // The production alias is known once the project has had a production deployment; read it again.
  const again = await call("GET", `/v9/projects/${name}`, "");
  if (again.ok) project = await read(again);

  return {
    status: "deployed",
    project: name,
    url: productionUrl(project),
    inspectorUrl: inspector && /^https:\/\/vercel\.com\//.test(inspector) ? inspector : undefined,
    fingerprint,
    files: paths,
  };
}
