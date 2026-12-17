/** Builders for CloudFront-shaped fixtures, so tests state only what they care about. */

export const items = <T>(list: T[]) => ({ Quantity: list.length, Items: list });

export function s3Origin(id: string, domain: string, opts: { oac?: string; oai?: string; path?: string } = {}) {
  return {
    Id: id,
    DomainName: domain,
    OriginPath: opts.path ?? "",
    CustomHeaders: items([]),
    S3OriginConfig: { OriginAccessIdentity: opts.oai ?? "" },
    OriginAccessControlId: opts.oac ?? "",
  };
}

export function customOrigin(
  id: string,
  domain: string,
  opts: { protocol?: "http-only" | "https-only" | "match-viewer"; path?: string; headers?: string[]; shield?: string } = {},
) {
  return {
    Id: id,
    DomainName: domain,
    OriginPath: opts.path ?? "",
    CustomHeaders: items((opts.headers ?? []).map((n) => ({ HeaderName: n, HeaderValue: "x-secret-value-do-not-leak" }))),
    CustomOriginConfig: {
      HTTPPort: 80,
      HTTPSPort: 443,
      OriginProtocolPolicy: opts.protocol ?? "https-only",
    },
    OriginShield: opts.shield ? { Enabled: true, OriginShieldRegion: opts.shield } : { Enabled: false },
  };
}

export function vpcOrigin(id: string, domain = "internal.example.internal") {
  return {
    Id: id,
    DomainName: domain,
    OriginPath: "",
    CustomHeaders: items([]),
    VpcOriginConfig: { VpcOriginId: "vo-0123456789abcdef0" },
  };
}

export interface BehaviorOpts {
  pattern?: string;
  origin: string;
  cachePolicyId?: string;
  legacyTtl?: { min?: number; def?: number; max?: number };
  methods?: string[];
  signed?: boolean;
  cfFunction?: string;
  lambdaEdge?: string;
  headersPolicy?: string;
}

export function behavior(o: BehaviorOpts) {
  const b: Record<string, unknown> = {
    TargetOriginId: o.origin,
    ViewerProtocolPolicy: "redirect-to-https",
    AllowedMethods: { Quantity: 2, Items: o.methods ?? ["GET", "HEAD"] },
  };
  if (o.pattern) b.PathPattern = o.pattern;
  if (o.cachePolicyId) b.CachePolicyId = o.cachePolicyId;
  if (o.legacyTtl) {
    if (o.legacyTtl.min !== undefined) b.MinTTL = o.legacyTtl.min;
    if (o.legacyTtl.def !== undefined) b.DefaultTTL = o.legacyTtl.def;
    if (o.legacyTtl.max !== undefined) b.MaxTTL = o.legacyTtl.max;
  }
  if (o.signed) b.TrustedKeyGroups = { Enabled: true, Quantity: 1, Items: ["kg-1"] };
  if (o.cfFunction) {
    b.FunctionAssociations = items([
      { EventType: "viewer-request", FunctionARN: `arn:aws:cloudfront::111122223333:function/${o.cfFunction}` },
    ]);
  }
  if (o.headersPolicy) b.ResponseHeadersPolicyId = o.headersPolicy;
  if (o.lambdaEdge) {
    b.LambdaFunctionAssociations = items([
      { EventType: "origin-request", LambdaFunctionARN: `arn:aws:lambda:us-east-1:111122223333:function:${o.lambdaEdge}:3` },
    ]);
  }
  return b;
}

export interface ConfigOpts {
  origins: unknown[];
  groups?: { id: string; members: string[]; codes?: number[] }[];
  behaviors?: unknown[];
  default: unknown;
  aliases?: string[];
  waf?: string;
  geo?: { type: "whitelist" | "blacklist"; countries: string[] };
  errors?: { code: number; page?: string; response?: string }[];
  comment?: string;
}

/** Shape of `aws cloudfront get-distribution-config`. */
export function distConfig(o: ConfigOpts) {
  return {
    ETag: "E2QWRUHAPOMQZL",
    DistributionConfig: {
      CallerReference: "demo",
      Aliases: items(o.aliases ?? []),
      Comment: o.comment ?? "",
      Origins: items(o.origins),
      OriginGroups: o.groups
        ? items(
            o.groups.map((g) => ({
              Id: g.id,
              FailoverCriteria: { StatusCodes: items(g.codes ?? [500, 502, 503, 504]) },
              Members: items(g.members.map((m) => ({ OriginId: m }))),
            })),
          )
        : { Quantity: 0 },
      DefaultCacheBehavior: o.default,
      CacheBehaviors: items(o.behaviors ?? []),
      ...(o.waf ? { WebACLId: o.waf } : {}),
      Restrictions: {
        GeoRestriction: o.geo
          ? { RestrictionType: o.geo.type, Quantity: o.geo.countries.length, Items: o.geo.countries }
          : { RestrictionType: "none", Quantity: 0 },
      },
      CustomErrorResponses: items(
        (o.errors ?? []).map((e) => ({
          ErrorCode: e.code,
          ResponsePagePath: e.page ?? "",
          ResponseCode: e.response ?? String(e.code),
          ErrorCachingMinTTL: 60,
        })),
      ),
      Enabled: true,
    },
  };
}

export const MANAGED_OPTIMIZED = "658327ea-f89d-4fab-a63d-7e88639e58f6";
export const MANAGED_DISABLED = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad";
export const CUSTOM_POLICY = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

/** A small estate with one of each interesting thing. */
export function smallEstate() {
  return distConfig({
    aliases: ["www.shop.example.com", "shop.example.com"],
    origins: [
      s3Origin("assets", "assets-bucket.s3.us-east-1.amazonaws.com", { oac: "E1OACID" }),
      customOrigin("web", "web-alb-123456.us-east-1.elb.amazonaws.com", { headers: ["X-Origin-Verify"] }),
      customOrigin("api", "abc123.execute-api.us-east-1.amazonaws.com", { path: "/prod" }),
    ],
    behaviors: [
      behavior({ pattern: "/static/*", origin: "assets", cachePolicyId: MANAGED_OPTIMIZED }),
      behavior({ pattern: "/api/*", origin: "api", cachePolicyId: MANAGED_DISABLED, methods: ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "POST", "DELETE"] }),
    ],
    default: behavior({ origin: "web", cachePolicyId: CUSTOM_POLICY }),
  });
}
