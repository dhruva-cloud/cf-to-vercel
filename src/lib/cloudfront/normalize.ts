import { MANAGED_CACHE_POLICIES } from "./managed-policies";
import { flattenResponseHeadersPolicy } from "./response-headers";
import {
  ConfigError,
  type Behavior,
  type CacheInfo,
  type CustomError,
  type Distribution,
  type EdgeFunction,
  type Failover,
  type NormalizeResult,
  type Origin,
  type OriginKind,
  type ResolvedCachePolicy,
  type ResolvedFunctions,
  type ResolvedResponseHeadersPolicies,
  type ResponseHeadersInfo,
} from "./types";

type Raw = Record<string, unknown>;

export const LIMITS = { maxBehaviors: 40, maxOrigins: 40, maxAliases: 100 } as const;

const isObj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): Raw => (isObj(v) ? v : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
/** CloudFront wraps lists as { Quantity, Items: [...] }. */
const items = (v: unknown): Raw[] => {
  const list = obj(v).Items;
  return Array.isArray(list) ? list.filter(isObj) : [];
};
const strs = (v: unknown): string[] => {
  const list = obj(v).Items;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
};

const nums = (v: unknown): number[] => {
  const list = obj(v).Items;
  return Array.isArray(list) ? list.filter((x): x is number => typeof x === "number" && Number.isFinite(x)) : [];
};

const S3_REST = /\.s3([.-][a-z0-9-]+)?\.amazonaws\.com$/;
const S3_WEBSITE = /\.s3-website([.-][a-z0-9-]+)?\.amazonaws\.com$/;
const APIGW = /\.execute-api\.([a-z0-9-]+)\.amazonaws\.com$/;
const LAMBDA_URL = /\.lambda-url\.([a-z0-9-]+)\.on\.aws$/;
const ELB = /\.([a-z0-9-]+)\.elb\.amazonaws\.com$/;

export function regionFromDomain(host: string): string | undefined {
  const h = host.toLowerCase();
  let m = h.match(APIGW);
  if (m) return m[1];
  m = h.match(LAMBDA_URL);
  if (m) return m[1];
  m = h.match(ELB);
  if (m) return m[1];
  m = h.match(/\.s3-website[.-]([a-z0-9-]+)\.amazonaws\.com$/);
  if (m) return m[1];
  m = h.match(/\.s3[.-]([a-z0-9-]+)\.amazonaws\.com$/);
  if (m && m[1] !== "dualstack") return m[1];
  return undefined; // global S3 endpoint or non-AWS host
}

function classifyOrigin(o: Raw, host: string): OriginKind {
  if (isObj(o.VpcOriginConfig)) return "vpc-origin";
  const custom = isObj(o.CustomOriginConfig) ? o.CustomOriginConfig : undefined;
  const s3 = isObj(o.S3OriginConfig) ? o.S3OriginConfig : undefined;
  const h = host.toLowerCase();

  if (s3 || (!custom && S3_REST.test(h))) {
    const oac = str(o.OriginAccessControlId);
    const oai = str(obj(s3).OriginAccessIdentity);
    if (oac) return "s3-oac";
    if (oai) return "s3-oai";
    return "s3-public";
  }
  if (S3_WEBSITE.test(h)) return "s3-website";
  if (APIGW.test(h)) return "api-gateway";
  if (LAMBDA_URL.test(h)) return "lambda-url";
  if (ELB.test(h)) return "alb";
  if (custom) return "custom-http";
  return "unknown";
}

function normOrigin(o: Raw): Origin {
  const domain = str(o.DomainName);
  const kind = classifyOrigin(o, domain);
  const custom = obj(o.CustomOriginConfig);
  const policy = str(custom.OriginProtocolPolicy);
  const shield = obj(o.OriginShield);
  return {
    id: str(o.Id),
    domain,
    path: str(o.OriginPath),
    kind,
    awsRegion: regionFromDomain(domain),
    protocolPolicy:
      policy === "http-only" || policy === "https-only" || policy === "match-viewer"
        ? policy
        : undefined,
    // Names only. Values of origin custom headers are shared secrets in practice.
    customHeaderNames: items(o.CustomHeaders)
      .map((h) => str(h.HeaderName))
      .filter(Boolean),
    shield: shield.Enabled === true ? { region: str(shield.OriginShieldRegion) || undefined } : undefined,
  };
}

function lastSegment(arn: string, sep: string): string {
  const after = arn.split(sep).pop() ?? arn;
  return after.split(":")[0] ?? after;
}

function normEdge(b: Raw, functions: ResolvedFunctions): EdgeFunction[] {
  const out: EdgeFunction[] = [];
  for (const f of items(b.FunctionAssociations)) {
    const eventType = str(f.EventType);
    const name = lastSegment(str(f.FunctionARN), "function/");
    // Code is only looked up for viewer-request functions, the only kind the middleware can run.
    const code = eventType === "viewer-request" && Object.prototype.hasOwnProperty.call(functions, name) ? functions[name] : undefined;
    out.push({
      kind: "cloudfront-function",
      eventType,
      name,
      ...(code ? { code: { text: code.text, problems: [...code.problems] } } : {}),
    });
  }
  for (const f of items(b.LambdaFunctionAssociations)) {
    out.push({
      kind: "lambda-edge",
      eventType: str(f.EventType),
      name: lastSegment(str(f.LambdaFunctionARN), "function:"),
    });
  }
  return out;
}

function normCache(
  b: Raw,
  resolved: Record<string, ResolvedCachePolicy>,
): CacheInfo {
  const id = str(b.CachePolicyId);
  if (id) {
    const managed = MANAGED_CACHE_POLICIES[id];
    if (managed) {
      return {
        source: "managed",
        policyName: managed.name,
        minTtl: managed.minTtl,
        defaultTtl: managed.defaultTtl,
        maxTtl: managed.maxTtl,
      };
    }
    const r = resolved[id];
    if (r) {
      return {
        source: "resolved",
        policyName: r.name,
        minTtl: r.minTtl,
        defaultTtl: r.defaultTtl,
        maxTtl: r.maxTtl,
      };
    }
    return { source: "unknown", policyName: "unresolved cache policy" };
  }
  const min = num(b.MinTTL);
  const def = num(b.DefaultTTL);
  const max = num(b.MaxTTL);
  if (min !== undefined || def !== undefined || max !== undefined) {
    return { source: "legacy", minTtl: min, defaultTtl: def, maxTtl: max };
  }
  return { source: "unknown" };
}

/** Origin groups by id. A group's first member is its primary origin. */
function normGroups(v: unknown, originIds: Set<string>): Map<string, Failover> {
  const out = new Map<string, Failover>();
  for (const g of items(v)) {
    const groupId = str(g.Id);
    const members = items(g.Members)
      .map((m) => str(m.OriginId))
      .filter(Boolean);
    if (!groupId || members.length === 0) continue;
    for (const m of members) {
      if (!originIds.has(m)) {
        throw new ConfigError(`Origin group "${groupId}" lists origin "${m}", which is not defined in Origins.`);
      }
    }
    out.set(groupId, {
      groupId,
      members,
      statusCodes: nums(obj(obj(g.FailoverCriteria).StatusCodes)),
    });
  }
  return out;
}

function normResponseHeaders(b: Raw, policies: ResolvedResponseHeadersPolicies): ResponseHeadersInfo | undefined {
  const policyId = str(b.ResponseHeadersPolicyId);
  if (!policyId) return undefined;
  const config = policies[policyId];
  if (!isObj(config)) return { policyId, untranslated: [] };
  const flat = flattenResponseHeadersPolicy(config);
  return { policyId, name: flat.name, headers: flat.headers, untranslated: flat.untranslated };
}

const enabled = (v: unknown): boolean => obj(v).Enabled === true;

interface Resolvers {
  cachePolicies: Record<string, ResolvedCachePolicy>;
  headerPolicies: ResolvedResponseHeadersPolicies;
  functions: ResolvedFunctions;
  groups: Map<string, Failover>;
}

function normBehavior(b: Raw, index: number, isDefault: boolean, r: Resolvers): Behavior {
  const target = str(b.TargetOriginId);
  // A behavior can target an origin group; the group's first member is the primary origin.
  const failover = r.groups.get(target);
  return {
    id: isDefault ? "default" : `b${index}`,
    pattern: isDefault ? "*" : str(b.PathPattern),
    isDefault,
    originId: failover ? failover.members[0] : target,
    failover,
    allowedMethods: strs(b.AllowedMethods),
    signed: enabled(b.TrustedKeyGroups) || enabled(b.TrustedSigners),
    edgeFunctions: normEdge(b, r.functions),
    cache: normCache(b, r.cachePolicies),
    hasOriginRequestPolicy: !!str(b.OriginRequestPolicyId),
    responseHeaders: normResponseHeaders(b, r.headerPolicies),
  };
}

function normErrors(v: unknown): CustomError[] {
  return items(v)
    .map((e) => ({
      code: num(e.ErrorCode) ?? 0,
      responseCode: str(e.ResponseCode) || undefined,
      pagePath: str(e.ResponsePagePath) || undefined,
      minTtl: num(e.ErrorCachingMinTTL),
    }))
    .filter((e) => e.code > 0);
}

export interface NormalizeOptions {
  resolvedCachePolicies?: Record<string, ResolvedCachePolicy>;
  resolvedResponseHeadersPolicies?: ResolvedResponseHeadersPolicies;
  /** CloudFront Function code read from AWS, by name. */
  resolvedFunctions?: ResolvedFunctions;
}

/**
 * Accepts: the output of `aws cloudfront get-distribution-config`,
 * `get-distribution`, or a bare DistributionConfig. Throws ConfigError with a
 * message that is safe to show to the user.
 */
export function normalizeDistribution(
  input: unknown,
  opts: NormalizeOptions = {},
): NormalizeResult {
  if (!isObj(input)) throw new ConfigError("Expected a JSON object (a CloudFront distribution config).");

  const warnings: string[] = [];
  let cfg: Raw = input;
  let id: string | undefined;
  let domainName: string | undefined;

  if (isObj(input.Distribution)) {
    id = str(input.Distribution.Id) || undefined;
    domainName = str(input.Distribution.DomainName) || undefined;
    cfg = obj(input.Distribution.DistributionConfig);
  } else if (isObj(input.DistributionConfig)) {
    cfg = input.DistributionConfig;
  }

  const rawOrigins = items(cfg.Origins);
  if (rawOrigins.length === 0) {
    throw new ConfigError(
      "No origins found. Paste the output of `aws cloudfront get-distribution-config` (with or without the DistributionConfig wrapper).",
    );
  }
  if (!isObj(cfg.DefaultCacheBehavior)) {
    throw new ConfigError("No DefaultCacheBehavior found in the config.");
  }
  const rawBehaviors = items(cfg.CacheBehaviors);
  if (rawOrigins.length > LIMITS.maxOrigins || rawBehaviors.length + 1 > LIMITS.maxBehaviors) {
    throw new ConfigError(
      `Config is larger than this demo accepts (max ${LIMITS.maxOrigins} origins, ${LIMITS.maxBehaviors} behaviors).`,
    );
  }

  const origins = rawOrigins.map(normOrigin);
  const originIds = new Set(origins.map((o) => o.id));
  const resolvers: Resolvers = {
    cachePolicies: opts.resolvedCachePolicies ?? {},
    headerPolicies: opts.resolvedResponseHeadersPolicies ?? {},
    functions: opts.resolvedFunctions ?? {},
    groups: normGroups(obj(cfg.OriginGroups), originIds),
  };
  const behaviors = [
    ...rawBehaviors.map((b, i) => normBehavior(b, i, false, resolvers)),
    normBehavior(cfg.DefaultCacheBehavior as Raw, rawBehaviors.length, true, resolvers),
  ];

  for (const b of behaviors) {
    if (!originIds.has(b.originId)) {
      throw new ConfigError(
        `Behavior "${b.pattern}" targets origin "${b.originId}", which is not defined in Origins.`,
      );
    }
    if (b.cache.source === "unknown") {
      warnings.push(
        `Cache policy TTLs are unknown for ${b.isDefault ? "the default behavior" : `the path ${b.pattern}`}, so the Caching tab flags it instead of guessing.`,
      );
    }
  }

  const geoRaw = obj(obj(cfg.Restrictions).GeoRestriction);
  const geoType = str(geoRaw.RestrictionType);
  const geo: Distribution["geo"] =
    geoType === "whitelist" || geoType === "blacklist"
      ? { type: geoType as "whitelist" | "blacklist", countries: strs(geoRaw).slice(0, 300) }
      : undefined;

  const dist: Distribution = {
    id,
    domainName,
    comment: str(cfg.Comment),
    aliases: strs(cfg.Aliases).slice(0, LIMITS.maxAliases),
    origins,
    behaviors,
    wafAclArn: str(cfg.WebACLId) || undefined,
    customErrors: normErrors(cfg.CustomErrorResponses),
    geo,
  };
  return { dist, warnings };
}
