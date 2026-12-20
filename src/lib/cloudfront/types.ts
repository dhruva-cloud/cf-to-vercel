/**
 * Normalized view of a CloudFront distribution config.
 *
 * Everything downstream (rules, model prompt, plan generator, UI) works on this shape,
 * never on the raw AWS JSON. The normalizer is the only place that touches PascalCase
 * AWS fields, and it deliberately drops anything that could carry a secret
 * (origin custom header VALUES, key group ids, certificate details).
 */

export type OriginKind =
  | "s3-oac" // S3 REST endpoint locked to CloudFront by Origin Access Control
  | "s3-oai" // S3 REST endpoint locked to CloudFront by legacy Origin Access Identity
  | "s3-public" // S3 REST endpoint with no OAC/OAI: bucket must be publicly readable
  | "s3-website" // S3 static-website endpoint (HTTP only)
  | "alb" // Elastic Load Balancer
  | "api-gateway" // API Gateway execute-api endpoint
  | "lambda-url" // Lambda function URL
  | "vpc-origin" // CloudFront VPC origin (private)
  | "custom-http" // any other custom origin
  | "unknown";

export interface Origin {
  id: string;
  domain: string;
  /** OriginPath: CloudFront prepends this to the viewer path when it calls the origin. */
  path: string;
  kind: OriginKind;
  awsRegion?: string;
  /** For custom origins: how CloudFront talks to the origin. */
  protocolPolicy?: "http-only" | "https-only" | "match-viewer";
  /** Names only. Values are never read: they are usually shared secrets. */
  customHeaderNames: string[];
  /** Origin Shield: one extra CloudFront cache layer in a single region, in front of this origin. */
  shield?: { region?: string };
}

/** An origin group: CloudFront retries the next member when the first answers with one of these codes. */
export interface Failover {
  groupId: string;
  /** Primary first. */
  members: string[];
  statusCodes: number[];
}

/** What a behavior's response headers policy contributes. */
export interface ResponseHeadersInfo {
  policyId: string;
  /** Set only when the policy's contents were available (a live read or a scenario file). */
  name?: string;
  headers?: { key: string; value: string }[];
  /** Parts of the policy that were not translated, as short plain-text sentences. */
  untranslated: string[];
}

export interface EdgeFunction {
  kind: "cloudfront-function" | "lambda-edge";
  eventType: string;
  name: string;
  /**
   * Only for a viewer-request CloudFront Function on a live read: its code from the LIVE stage and the
   * reasons it cannot run unchanged as Vercel middleware. Missing when the code was not looked up
   * (a pasted config); `text` is missing when AWS did not return the code.
   */
  code?: FunctionCode;
}

export interface FunctionCode {
  /** The published (LIVE) code. Missing when it could not be read, or was set aside because it holds a credential. */
  text?: string;
  /** Empty when the code can run unchanged in the generated middleware. Short sentences written by this tool. */
  problems: string[];
}

/** CloudFront Function code read from AWS, by function name. */
export type ResolvedFunctions = Record<string, FunctionCode>;

export interface CacheInfo {
  source: "managed" | "resolved" | "legacy" | "unknown";
  policyName?: string;
  minTtl?: number;
  defaultTtl?: number;
  maxTtl?: number;
}

export interface Behavior {
  /** `default` or `b<index>` in CloudFront precedence order. */
  id: string;
  /** CloudFront path pattern. The default behavior is `*`. */
  pattern: string;
  isDefault: boolean;
  /** The origin that serves this path. For an origin group this is its primary member. */
  originId: string;
  /** Set when the behavior targets an origin group; `originId` is then the group's first member. */
  failover?: Failover;
  allowedMethods: string[];
  /** Trusted key groups / trusted signers enabled: viewers present signed URLs or cookies. */
  signed: boolean;
  edgeFunctions: EdgeFunction[];
  cache: CacheInfo;
  hasOriginRequestPolicy: boolean;
  responseHeaders?: ResponseHeadersInfo;
}

export interface CustomError {
  code: number;
  responseCode?: string;
  pagePath?: string;
  minTtl?: number;
}

export interface Geo {
  type: "whitelist" | "blacklist";
  countries: string[];
}

export interface Distribution {
  id?: string;
  /** dXXXX.cloudfront.net, only known when read live. */
  domainName?: string;
  comment: string;
  aliases: string[];
  origins: Origin[];
  /** In CloudFront precedence order; the default behavior is last. */
  behaviors: Behavior[];
  wafAclArn?: string;
  customErrors: CustomError[];
  geo?: Geo;
}

export interface NormalizeResult {
  dist: Distribution;
  warnings: string[];
}

/** Cache policies resolved from AWS (custom policy id -> TTLs). */
export interface ResolvedCachePolicy {
  name?: string;
  minTtl?: number;
  defaultTtl?: number;
  maxTtl?: number;
}

/**
 * Response headers policies resolved from AWS (policy id -> the `ResponseHeadersPolicyConfig`
 * object that `GetResponseHeadersPolicy` returns). The distribution config only carries the id.
 */
export type ResolvedResponseHeadersPolicies = Record<string, unknown>;

/**
 * Policies that a saved scenario carries next to its distribution config, standing in for the
 * lookups a live read would make. Saved scenarios stay readable offline this way.
 */
export interface ResolvedPolicies {
  cachePolicies?: Record<string, ResolvedCachePolicy>;
  responseHeadersPolicies?: ResolvedResponseHeadersPolicies;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}
