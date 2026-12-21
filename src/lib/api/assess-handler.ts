import { ZodError } from "zod";
import { ConfigError } from "../cloudfront/types";
import {
  AwsReadError,
  awsConfigured,
  distributionAllowed,
  listDistributions,
  readDistribution,
  type AwsEnv,
  type CloudFrontLike,
  type DistributionList,
  type LiveDistribution,
} from "../aws/reader";
import { assess, type AssessInput, type Picker } from "../engine/assess";
import type { PresetId } from "../engine/types";
import { clean } from "../engine/util";
import { MirrorError, deployMirror, mirrorConfigured, type FetchLike, type MirrorEnv, type MirrorResult } from "../vercel/mirror";
import { AssessRequestSchema, DeployRequestSchema, MAX_BODY_BYTES } from "./schema";

/**
 * Request handling lives here (not in the route file) so it can be tested with plain Requests and
 * fake dependencies. The route files only wire the real dependencies in.
 */
export interface Deps {
  awsEnv: () => AwsEnv;
  awsClient: (roleArn: string) => CloudFrontLike;
  /** Undefined when the model path is switched off. */
  picker: () => Picker | undefined;
  modelStatus: () => { enabled: boolean; reason?: string; id?: string };
  classify: (text: string) => Promise<PresetId[]>;
  mirrorEnv: () => MirrorEnv;
  fetch: FetchLike;
}

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const fail = (status: number, error: string) => json({ error }, status);

export async function handleAssess(req: Request, deps: Deps): Promise<Response> {
  try {
    const declared = Number(req.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY_BYTES) return fail(413, `The request is too large (limit ${MAX_BODY_BYTES / 1000} KB).`);
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return fail(413, `The request is too large (limit ${MAX_BODY_BYTES / 1000} KB).`);

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return fail(400, "The request body must be valid JSON.");
    }
    const parsed = AssessRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      return fail(400, `Invalid request: ${i.path.join(".") || "body"} ${i.message}`.slice(0, 240));
    }
    const body = parsed.data;

    // 1. Where does the config come from? A live read also looks up the policies the config names.
    let config: unknown;
    let live: LiveDistribution | undefined;
    if (body.source.kind === "json") {
      config = body.source.config;
    } else {
      const read = await readLive(deps, body.source.distributionId);
      if (read instanceof Response) return read;
      live = read;
      config = live.config;
    }

    // 2. Is the model allowed to run?
    const status = deps.modelStatus();
    const modelOn = status.enabled && !body.rulesOnly;
    const rulesOnlyReason = body.rulesOnly ? "Rules-only mode was selected." : status.enabled ? undefined : status.reason;

    // 3. A constraint in the user's own words becomes presets, or is reported as not understood.
    const presets = new Set<PresetId>(body.presets ?? []);
    const unmapped: string[] = [];
    const free = body.freeText?.trim();
    if (free) {
      if (modelOn) {
        try {
          const matched = await deps.classify(free);
          matched.forEach((p) => presets.add(p));
          if (matched.length === 0) unmapped.push(free);
        } catch {
          unmapped.push(free);
        }
      } else {
        unmapped.push(free);
      }
    }

    const input: AssessInput = {
      config,
      note: body.note ?? "",
      constraints: [...presets],
      prior: body.prior,
      overrides: body.overrides,
      resolvedCachePolicies: live?.resolvedCachePolicies,
      resolvedResponseHeadersPolicies: live?.resolvedResponseHeadersPolicies,
      resolvedFunctions: live?.resolvedFunctions,
      distributionMeta: live ? { id: live.id, domainName: live.domainName } : undefined,
      unmappedConstraints: unmapped,
      rulesOnlyReason: modelOn ? undefined : rulesOnlyReason,
    };
    const assessment = await assess(input, { picker: modelOn ? deps.picker() : undefined });
    return json({ assessment });
  } catch (e) {
    if (e instanceof ConfigError) return fail(400, clean(e.message, 300));
    if (e instanceof AwsReadError) return fail(e.status, e.message);
    if (e instanceof ZodError) return fail(400, "Invalid request.");
    console.error("assess failed", e instanceof Error ? e.name : typeof e);
    return fail(500, "The assessment failed unexpectedly.");
  }
}

/** Reads an allowed distribution, or returns the error response to send. */
async function readLive(deps: Deps, id: string): Promise<LiveDistribution | Response> {
  const env = deps.awsEnv();
  if (!awsConfigured(env) || !env.roleArn) return fail(503, "Reading from AWS is not configured in this deployment.");
  if (!distributionAllowed(env, id)) return fail(403, "That distribution is not in this deployment's allowlist.");
  return readDistribution(deps.awsClient(env.roleArn), id);
}

export interface DeployResponse {
  mirror: MirrorResult;
  /** Paths that need a person's decision; the rules leave them out of vercel.json rather than guess. */
  undecided: string[];
  todos: number;
}

/**
 * Reads a live distribution, turns it into vercel.json with the rules alone, and deploys that to the mirror
 * project. The model is never used here, so the mirror changes only when CloudFront does.
 */
export async function handleDeploy(req: Request, deps: Deps): Promise<Response> {
  try {
    const text = await req.text();
    if (text.length > 2_000) return fail(413, "The request is too large.");
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return fail(400, "The request body must be valid JSON.");
    }
    const parsed = DeployRequestSchema.safeParse(raw);
    if (!parsed.success) return fail(400, "Invalid request: send { distributionId }.");
    const mirrorEnv = deps.mirrorEnv();
    if (!mirrorConfigured(mirrorEnv)) return fail(503, "Deploying to Vercel is not configured in this deployment.");

    const live = await readLive(deps, parsed.data.distributionId);
    if (live instanceof Response) return live;
    const a = await assess({
      config: live.config,
      note: "",
      resolvedCachePolicies: live.resolvedCachePolicies,
      resolvedResponseHeadersPolicies: live.resolvedResponseHeadersPolicies,
      resolvedFunctions: live.resolvedFunctions,
      distributionMeta: { id: live.id, domainName: live.domainName },
      rulesOnlyReason: "Deployments use the rules alone.",
    });
    const failed = a.invariants.filter((i) => !i.ok);
    if (failed.length) return fail(422, `Not deployed: a safety check failed (${clean(failed[0].title, 120)}).`);
    // Undecided paths are left out of vercel.json. Without the catch-all, the mirror would answer 404 for most
    // paths, and this deployment would replace one that worked, so nothing is deployed.
    if (a.verdicts.find((v) => v.rowId === "default")?.treatment === "decide") {
      return fail(
        422,
        "Not deployed: the default path (*) needs a decision, so the mirror would answer 404 for most paths. The mirror stays as it is. The * row in the tool says why.",
      );
    }
    if (!a.plan.vercelJson.rewrites && !a.plan.vercelJson.redirects) {
      return fail(422, "Not deployed: this distribution produces no rewrites or redirects, so the mirror would serve nothing.");
    }

    const files = [{ path: "vercel.json", content: a.plan.vercelJsonText }, ...(a.plan.middleware?.files ?? [])];
    const mirror = await deployMirror({ env: mirrorEnv, fetch: deps.fetch, files, distributionId: live.id });
    return json({ mirror, undecided: a.plan.decisions.map((d) => d.pattern), todos: a.plan.todos.length } satisfies DeployResponse);
  } catch (e) {
    if (e instanceof ConfigError) return fail(400, clean(e.message, 300));
    if (e instanceof AwsReadError) return fail(e.status, e.message);
    if (e instanceof MirrorError) return fail(e.status, e.message);
    console.error("deploy failed", e instanceof Error ? e.name : typeof e);
    return fail(500, "The deployment failed unexpectedly.");
  }
}

export interface Status {
  model: { enabled: boolean; id?: string; reason?: string };
  aws: { configured: boolean };
  mirror: { configured: boolean; project?: string };
}

export function handleStatus(deps: Deps): Response {
  const m = deps.modelStatus();
  const mirror = deps.mirrorEnv();
  return json({
    model: { enabled: m.enabled, id: m.id, reason: m.reason },
    aws: { configured: awsConfigured(deps.awsEnv()) },
    mirror: mirrorConfigured(mirror) ? { configured: true, project: mirror.project } : { configured: false },
  } satisfies Status);
}

export async function handleListDistributions(deps: Deps): Promise<Response> {
  const env = deps.awsEnv();
  if (!awsConfigured(env) || !env.roleArn) {
    return json({ available: false, reason: "Reading from AWS is not configured in this deployment.", distributions: [], unavailable: [] });
  }
  try {
    const list: DistributionList = await listDistributions(deps.awsClient(env.roleArn), env.ids);
    return json({ available: list.distributions.length > 0, reason: list.distributions.length ? undefined : env.ids.length ? "None of the allowlisted distributions could be read." : "The role can see no distributions.", ...list });
  } catch (e) {
    const m = e instanceof AwsReadError ? e.message : "Reading from AWS failed.";
    return json({ available: false, reason: m, distributions: [], unavailable: [] });
  }
}

