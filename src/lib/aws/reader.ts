import {
  CloudFrontClient,
  GetCachePolicyCommand,
  GetDistributionCommand,
  GetFunctionCommand,
  GetResponseHeadersPolicyCommand,
  ListDistributionsCommand,
} from "@aws-sdk/client-cloudfront";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { MAX_FUNCTION_BYTES, checkFunctionCode, holdsCredential } from "../cloudfront/function-code";
import { MANAGED_CACHE_POLICIES } from "../cloudfront/managed-policies";
import type { FunctionCode, ResolvedCachePolicy, ResolvedFunctions, ResolvedResponseHeadersPolicies } from "../cloudfront/types";
import { clean } from "../engine/util";

/**
 * Read-only access to a personal sandbox AWS account.
 *
 *  - No stored AWS keys anywhere: the function exchanges its Vercel OIDC token for short-lived
 *    credentials by assuming a role (see AWS_SETUP.md). The role can only read.
 *  - With DEMO_DISTRIBUTION_IDS set, only those distributions can be read. Without it, the tool lists the
 *    distributions the role can see (ListDistributions) and the role's policy is the only boundary.
 *    Ids are validated before they reach the AWS SDK either way.
 *  - Only read calls are made: ListDistributions (without an allowlist), GetDistribution, GetCachePolicy for
 *    custom cache policies only, GetResponseHeadersPolicy for the policies the behaviors name, and
 *    GetFunction (LIVE stage) for the CloudFront Functions that run at viewer-request.
 *  - Function code is checked here (compiled, never run) and is never sent to the model.
 *  - AWS error text is never forwarded to the browser; it can contain account ids and ARNs.
 */

/** CloudFront ids are 13-14 upper-case alphanumerics; be a little generous, never permissive. */
export const DISTRIBUTION_ID = /^[A-Z0-9]{8,20}$/;
const MAX_CUSTOM_POLICIES = 10;
/** Most distributions listed when there is no allowlist. */
const MAX_LISTED = 25;
const AWS_TIMEOUT_MS = 8_000;

export interface AwsEnv {
  roleArn?: string;
  ids: string[];
}

export function readAwsEnv(env: Record<string, string | undefined> = process.env): AwsEnv {
  const roleArn = env.AWS_ROLE_ARN?.trim() || undefined;
  const ids = (env.DEMO_DISTRIBUTION_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => DISTRIBUTION_ID.test(s))
    .slice(0, 5);
  return { roleArn, ids };
}

/** Live reads need only the role. Without an allowlist, the tool lists what the role can see. */
export const awsConfigured = (e: AwsEnv) => Boolean(e.roleArn);

/** Whether a distribution may be read: on the allowlist when there is one, otherwise any well-formed id. */
export const distributionAllowed = (e: AwsEnv, id: string) => (e.ids.length ? e.ids.includes(id) : DISTRIBUTION_ID.test(id));

/** The one method of the AWS client this module needs, so tests can supply a fake. */
export interface CloudFrontLike {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

let cached: { roleArn: string; client: CloudFrontLike } | undefined;

export function createCloudFrontClient(roleArn: string): CloudFrontLike {
  if (cached?.roleArn === roleArn) return cached.client;
  const client = new CloudFrontClient({
    region: "us-east-1", // CloudFront's control plane lives here
    credentials: awsCredentialsProvider({ roleArn }),
    maxAttempts: 2,
  }) as unknown as CloudFrontLike;
  cached = { roleArn, client };
  return client;
}

export class AwsReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AwsReadError";
  }
}

/** Maps an AWS/SDK failure to a message that is safe to show. Looks at names, never at messages. */
export function mapAwsError(e: unknown): AwsReadError {
  const name = e instanceof Error ? e.name : "";
  if (/NoSuchDistribution/i.test(name)) return new AwsReadError("That distribution does not exist in the sandbox account.", 404);
  if (/AccessDenied|NotAuthorized|UnauthorizedOperation/i.test(name)) {
    return new AwsReadError("AWS denied the read. Check that the role's policy allows cloudfront:GetDistribution on this distribution.", 502);
  }
  if (/Credentials|ExpiredToken|InvalidIdentityToken|WebIdentity|Oidc|OIDC|AssumeRole/i.test(name)) {
    return new AwsReadError("Could not assume the AWS role. Check the OIDC provider, the role's trust policy and AWS_ROLE_ARN.", 502);
  }
  if (/abort|timeout/i.test(name)) return new AwsReadError("AWS did not answer in time.", 504);
  return new AwsReadError("Reading from AWS failed.", 502);
}

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);

const POLICY_ID = /^[A-Za-z0-9-]{10,64}$/;

/** A field's distinct, well-formed values across the default behavior and every cache behavior, capped. */
function behaviorIds(distribution: unknown, field: "CachePolicyId" | "ResponseHeadersPolicyId", skip: (id: string) => boolean): string[] {
  const cfg = isObj(distribution) && isObj(distribution.DistributionConfig) ? distribution.DistributionConfig : {};
  const behaviors: unknown[] = [];
  if (isObj(cfg.DefaultCacheBehavior)) behaviors.push(cfg.DefaultCacheBehavior);
  if (isObj(cfg.CacheBehaviors) && Array.isArray(cfg.CacheBehaviors.Items)) behaviors.push(...cfg.CacheBehaviors.Items);
  const ids = new Set<string>();
  for (const b of behaviors) {
    const id = isObj(b) && typeof b[field] === "string" ? b[field] : "";
    if (id && !skip(id) && POLICY_ID.test(id)) ids.add(id);
  }
  return [...ids].slice(0, MAX_CUSTOM_POLICIES);
}

const FUNCTION_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** Names of the CloudFront Functions that run at viewer-request on any behavior, sanitized and capped. */
export function viewerRequestFunctionNames(distribution: unknown): string[] {
  const cfg = isObj(distribution) && isObj(distribution.DistributionConfig) ? distribution.DistributionConfig : {};
  const behaviors: unknown[] = [];
  if (isObj(cfg.DefaultCacheBehavior)) behaviors.push(cfg.DefaultCacheBehavior);
  if (isObj(cfg.CacheBehaviors) && Array.isArray(cfg.CacheBehaviors.Items)) behaviors.push(...cfg.CacheBehaviors.Items);
  const names = new Set<string>();
  for (const b of behaviors) {
    const assoc = isObj(b) && isObj(b.FunctionAssociations) && Array.isArray(b.FunctionAssociations.Items) ? b.FunctionAssociations.Items : [];
    for (const f of assoc) {
      if (!isObj(f) || f.EventType !== "viewer-request" || typeof f.FunctionARN !== "string") continue;
      const name = (f.FunctionARN.split("function/").pop() ?? "").split(":")[0];
      if (FUNCTION_NAME.test(name)) names.add(name);
    }
  }
  return [...names].slice(0, MAX_CUSTOM_POLICIES);
}

/** Why a function's code could not be read, from the error's name only. */
function functionReadProblem(e: unknown): string {
  const name = e instanceof Error ? e.name : "";
  if (/AccessDenied|NotAuthorized|Unauthorized/i.test(name)) return "AWS denied reading its code. Allow cloudfront:GetFunction on the function.";
  if (/NoSuchFunction/i.test(name)) return "AWS has no published (LIVE) version of it.";
  if (/abort|timeout/i.test(name)) return "AWS did not return its code in time.";
  return "Its code could not be read.";
}

/** Reads one function's published code and checks it. Never throws: an unreadable function is reported, not guessed. */
async function readFunction(client: CloudFrontLike, name: string): Promise<FunctionCode> {
  try {
    const r = (await client.send(new GetFunctionCommand({ Name: name, Stage: "LIVE" }), withTimeout())) as { FunctionCode?: Uint8Array };
    const bytes = r.FunctionCode;
    if (!bytes || bytes.length === 0) return { problems: ["AWS returned no code for it."] };
    if (bytes.length > MAX_FUNCTION_BYTES) return { problems: ["It is larger than CloudFront's 10 KB limit for function code."] };
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { problems: ["Its code is not valid UTF-8 text."] };
    }
    const problems = checkFunctionCode(text);
    // Code that holds a credential is set aside whole: only the reason leaves this function.
    return holdsCredential(text) ? { problems } : { text, problems };
  } catch (e) {
    return { problems: [functionReadProblem(e)] };
  }
}

/** Ids of cache policies that are neither managed (known) nor already resolved. */
export const customPolicyIds = (distribution: unknown): string[] =>
  behaviorIds(distribution, "CachePolicyId", (id) => Boolean(MANAGED_CACHE_POLICIES[id]));

/** Ids of the response headers policies the behaviors name. Managed ones are read too: their contents are not bundled. */
export const responseHeadersPolicyIds = (distribution: unknown): string[] =>
  behaviorIds(distribution, "ResponseHeadersPolicyId", () => false);

export interface LiveDistribution {
  /** Shaped like `aws cloudfront get-distribution`, which the normalizer accepts as is. */
  config: unknown;
  id: string;
  domainName?: string;
  resolvedCachePolicies: Record<string, ResolvedCachePolicy>;
  /** Response headers policy configs by id, as `GetResponseHeadersPolicy` returns them. */
  resolvedResponseHeadersPolicies: ResolvedResponseHeadersPolicies;
  /** Code of the viewer-request CloudFront Functions, by name, with the reasons any cannot run on Vercel. */
  resolvedFunctions: ResolvedFunctions;
}

const withTimeout = () => ({ abortSignal: AbortSignal.timeout(AWS_TIMEOUT_MS) });

export async function readDistribution(client: CloudFrontLike, id: string): Promise<LiveDistribution> {
  if (!DISTRIBUTION_ID.test(id)) throw new AwsReadError("Not a valid distribution id.", 400);
  try {
    const out = (await client.send(new GetDistributionCommand({ Id: id }), withTimeout())) as { Distribution?: Raw };
    const d = out.Distribution;
    if (!isObj(d)) throw new AwsReadError("AWS returned no distribution.", 502);

    const resolved: Record<string, ResolvedCachePolicy> = {};
    const fetched = await Promise.all(
      customPolicyIds(d).map(async (policyId) => {
        try {
          const r = (await client.send(new GetCachePolicyCommand({ Id: policyId }), withTimeout())) as {
            CachePolicy?: { CachePolicyConfig?: { Name?: string; MinTTL?: number; DefaultTTL?: number; MaxTTL?: number } };
          };
          const c = r.CachePolicy?.CachePolicyConfig;
          return c ? ([policyId, { name: c.Name, minTtl: c.MinTTL, defaultTtl: c.DefaultTTL, maxTtl: c.MaxTTL }] as const) : null;
        } catch {
          return null; // an unreadable policy stays "unknown" and is flagged, never guessed
        }
      }),
    );
    for (const f of fetched) if (f) resolved[f[0]] = f[1];

    const headers: ResolvedResponseHeadersPolicies = {};
    const fetchedHeaders = await Promise.all(
      responseHeadersPolicyIds(d).map(async (policyId) => {
        try {
          const r = (await client.send(new GetResponseHeadersPolicyCommand({ Id: policyId }), withTimeout())) as {
            ResponseHeadersPolicy?: { ResponseHeadersPolicyConfig?: unknown };
          };
          const c = r.ResponseHeadersPolicy?.ResponseHeadersPolicyConfig;
          return isObj(c) ? ([policyId, c] as const) : null;
        } catch {
          return null; // an unreadable policy is reported as "not read", never guessed
        }
      }),
    );
    for (const f of fetchedHeaders) if (f) headers[f[0]] = f[1];

    const functions: ResolvedFunctions = {};
    const names = viewerRequestFunctionNames(d);
    const codes = await Promise.all(names.map((name) => readFunction(client, name)));
    names.forEach((name, i) => (functions[name] = codes[i]));

    return {
      config: { Distribution: d },
      id: typeof d.Id === "string" ? d.Id : id,
      domainName: typeof d.DomainName === "string" ? d.DomainName : undefined,
      resolvedCachePolicies: resolved,
      resolvedResponseHeadersPolicies: headers,
      resolvedFunctions: functions,
    };
  } catch (e) {
    throw e instanceof AwsReadError ? e : mapAwsError(e);
  }
}

export interface DistributionSummary {
  id: string;
  domainName?: string;
  aliases: string[];
  comment: string;
}

export interface DistributionList {
  distributions: DistributionSummary[];
  /** Allowlisted ids that could not be read, with a safe reason. */
  unavailable: { id: string; reason: string }[];
}

const summaryOf = (id: string, d: Raw, cfg: Raw): DistributionSummary => {
  const aliases = isObj(cfg.Aliases) && Array.isArray(cfg.Aliases.Items) ? cfg.Aliases.Items.filter((x): x is string => typeof x === "string") : [];
  return {
    id,
    domainName: typeof d.DomainName === "string" ? clean(d.DomainName, 100) : undefined,
    aliases: aliases.slice(0, 5).map((a) => clean(a, 100)),
    comment: clean(cfg.Comment, 100),
  };
};

/**
 * Lists the allowlisted distributions, or, with no allowlist, the ones the role can see.
 * Listing needs cloudfront:ListDistributions; a role without it is told so instead of failing silently.
 */
export async function listDistributions(client: CloudFrontLike, ids: string[]): Promise<DistributionList> {
  if (!ids.length) {
    try {
      const out = (await client.send(new ListDistributionsCommand({ MaxItems: MAX_LISTED }), withTimeout())) as {
        DistributionList?: { Items?: unknown[] };
      };
      const items = (out.DistributionList?.Items ?? []).filter(isObj);
      return {
        distributions: items
          .filter((d) => typeof d.Id === "string" && DISTRIBUTION_ID.test(d.Id))
          .slice(0, MAX_LISTED)
          // A list item carries Aliases and Comment at the top level, not inside DistributionConfig.
          .map((d) => summaryOf(d.Id as string, d, d)),
        unavailable: [],
      };
    } catch (e) {
      const err = e instanceof AwsReadError ? e : mapAwsError(e);
      if (err.message.startsWith("AWS denied")) {
        throw new AwsReadError("AWS denied the listing. Allow cloudfront:ListDistributions, or set DEMO_DISTRIBUTION_IDS.", 502);
      }
      throw err;
    }
  }
  const settled = await Promise.allSettled(
    ids.map(async (id) => {
      const out = (await client.send(new GetDistributionCommand({ Id: id }), withTimeout())) as { Distribution?: Raw };
      const d = out.Distribution;
      if (!isObj(d)) throw new AwsReadError("AWS returned no distribution.", 502);
      return summaryOf(id, d, isObj(d.DistributionConfig) ? d.DistributionConfig : {});
    }),
  );
  const out: DistributionList = { distributions: [], unavailable: [] };
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") out.distributions.push(r.value);
    else out.unavailable.push({ id: ids[i], reason: (r.reason instanceof AwsReadError ? r.reason : mapAwsError(r.reason)).message });
  });
  return out;
}
