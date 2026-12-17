import { ZodError } from "zod";
import { ConfigError } from "../cloudfront/types";
import {
  AwsReadError,
  awsConfigured,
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
import { assessInputFor, getScenario } from "../scenarios";
import { AssessRequestSchema, MAX_BODY_BYTES } from "./schema";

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

    // 1. Where does the config come from?
    let config: unknown;
    let live: LiveDistribution | undefined;
    // A saved scenario brings the policies its config refers to; a live read looks them up instead.
    let saved: ReturnType<typeof assessInputFor> | undefined;
    if (body.source.kind === "scenario") {
      const s = getScenario(body.source.id);
      if (!s) return fail(404, "Unknown scenario.");
      saved = assessInputFor(s);
      config = saved.config;
    } else if (body.source.kind === "json") {
      config = body.source.config;
    } else {
      const env = deps.awsEnv();
      if (!awsConfigured(env) || !env.roleArn) return fail(503, "Reading from AWS is not configured in this deployment.");
      if (!env.ids.includes(body.source.distributionId)) return fail(403, "That distribution is not in this demo's allowlist.");
      live = await readDistribution(deps.awsClient(env.roleArn), body.source.distributionId);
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
      resolvedCachePolicies: live?.resolvedCachePolicies ?? saved?.resolvedCachePolicies,
      resolvedResponseHeadersPolicies: live?.resolvedResponseHeadersPolicies ?? saved?.resolvedResponseHeadersPolicies,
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

export interface Status {
  model: { enabled: boolean; id?: string; reason?: string };
  aws: { configured: boolean };
}

export function handleStatus(deps: Deps): Response {
  const m = deps.modelStatus();
  return json({ model: { enabled: m.enabled, id: m.id, reason: m.reason }, aws: { configured: awsConfigured(deps.awsEnv()) } } satisfies Status);
}

export async function handleListDistributions(deps: Deps): Promise<Response> {
  const env = deps.awsEnv();
  if (!awsConfigured(env) || !env.roleArn) {
    return json({ available: false, reason: "Reading from AWS is not configured in this deployment.", distributions: [], unavailable: [] });
  }
  try {
    const list: DistributionList = await listDistributions(deps.awsClient(env.roleArn), env.ids);
    return json({ available: list.distributions.length > 0, reason: list.distributions.length ? undefined : "None of the allowlisted distributions could be read.", ...list });
  } catch (e) {
    const m = e instanceof AwsReadError ? e.message : "Reading from AWS failed.";
    return json({ available: false, reason: m, distributions: [], unavailable: [] });
  }
}

