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
}

export interface EdgeFunction {
  kind: "cloudfront-function" | "lambda-edge";
  eventType: string;
  name: string;
}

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
  originId: string;
  allowedMethods: string[];
  /** Trusted key groups / trusted signers enabled: viewers present signed URLs or cookies. */
  signed: boolean;
  edgeFunctions: EdgeFunction[];
  cache: CacheInfo;
  hasOriginRequestPolicy: boolean;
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

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}
