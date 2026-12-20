/**
 * Capability matrix: the only Vercel/AWS claims the tool is allowed to cite.
 *
 * Every verdict, risk and plan step that relies on a platform fact carries one of these ids,
 * and the invariants reject ids that are not in this list. That keeps the model from
 * inventing platform capabilities, and gives a reviewer a single place to audit claims.
 *
 * `verified` is the date a human-readable source was last read for that claim.
 * `null` means "not verified": the UI shows it as such and the plan avoids relying on it.
 * Text is paraphrased from the sources, not quoted.
 */

export interface Capability {
  id: string;
  claim: string;
  source: string;
  verified: string | null;
  /** Plan tier note, only where a doc stated one. */
  tier?: string;
}

const D = "2026-12-10";

export const CAPABILITIES: Capability[] = [
  {
    id: "rewrite.external-origin",
    claim:
      "A vercel.json rewrite can send a path to an external origin URL, so Vercel's CDN acts as a reverse proxy in front of it. The first matching rewrite wins, so specific paths go before the catch-all.",
    source: "https://vercel.com/docs/routing/rewrites",
    verified: D,
  },
  {
    id: "rewrite.domain-on-project",
    claim:
      "Once the domain is added to the Vercel project, requests to it pass through Vercel's CDN before reaching each origin.",
    source: "https://vercel.com/docs/rewrites",
    verified: D,
  },
  {
    id: "rewrite.forwarded-headers",
    claim:
      "Vercel forwards visitor-identifying headers (x-real-ip, x-forwarded-for, x-forwarded-host, x-forwarded-proto) to the external origin; an origin behind its own proxy should trust them only from Vercel.",
    source: "https://vercel.com/kb/guide/vercel-reverse-proxy-rewrites-external",
    verified: D,
  },
  {
    id: "rewrite.origin-secret",
    claim:
      "To make an origin accept only Vercel traffic, set a secret request header with a `routes` transform (value from an env var) and reject requests without it at the origin.",
    source: "https://vercel.com/docs/routing/rewrites",
    verified: D,
  },
  {
    id: "routes.combinable",
    claim:
      "`routes` (regex, with transforms) can be used in the same vercel.json as rewrites, redirects and headers. Keep each path in only one of them; this tool has not verified precedence between them.",
    source: "https://vercel.com/docs/project-configuration/vercel-json#routes",
    verified: D,
  },
  {
    id: "cache.external-default",
    claim:
      "For projects created on or after 2026-04-06, the CDN caches external-origin responses according to the origin's Cache-Control, CDN-Cache-Control and Vercel-CDN-Cache-Control. Older projects must opt in.",
    source:
      "https://vercel.com/changelog/vercels-cdn-now-respects-cache-control-headers-from-external-origins-by-default",
    verified: D,
  },
  {
    id: "cache.override-header",
    claim:
      "CDN-Cache-Control or Vercel-CDN-Cache-Control set in vercel.json `headers` overrides the upstream caching headers on an external rewrite.",
    source: "https://vercel.com/docs/routing/rewrites",
    verified: D,
  },
  {
    id: "cache.opt-out-header",
    claim:
      "Setting the x-vercel-enable-rewrite-caching header to 0 for a path stops Vercel caching upstream responses for it.",
    source: "https://vercel.com/docs/routing/rewrites",
    verified: D,
  },
  {
    id: "cache.tags",
    claim: "An origin can return Vercel-Cache-Tag to purge cached external content by tag.",
    source:
      "https://vercel.com/changelog/vercels-cdn-now-respects-cache-control-headers-from-external-origins-by-default",
    verified: D,
  },
  {
    id: "firewall.custom-rules",
    claim:
      "Firewall custom rules can log, deny, challenge, bypass or rate-limit matching requests, and are available on all plans.",
    source: "https://vercel.com/docs/vercel-firewall/vercel-waf/custom-rules",
    verified: D,
    tier: "all plans (custom rules)",
  },
  {
    id: "firewall.conditions",
    claim:
      "Rule conditions include request path, IP address, country, ASN and headers, and can be combined.",
    source: "https://vercel.com/docs/vercel-firewall/vercel-waf/rule-configuration",
    verified: D,
  },
  {
    id: "firewall.log-before-deny",
    claim:
      "Vercel recommends testing a Firewall rule with the Log action, and checking which IP is evaluated, before switching to Deny.",
    source: "https://vercel.com/docs/vercel-firewall/vercel-waf/trusted-ip-access",
    verified: D,
  },
  {
    id: "firewall.cli",
    claim: "The `vercel firewall` CLI can inspect traffic and manage custom rules.",
    source: "https://vercel.com/docs/cli/firewall",
    verified: D,
  },
  {
    id: "region.function-regions",
    claim:
      "vercel.json `regions` sets where Vercel Functions run (default iad1); it does not affect static files.",
    source: "https://vercel.com/docs/project-configuration/vercel-json#regions",
    verified: D,
  },
  {
    id: "private.dynamic-ips",
    claim:
      "Vercel deployments use dynamic IP addresses by default, so an origin cannot rely on an IP allowlist for Vercel traffic. Use a shared-secret header instead.",
    source: "https://vercel.com/kb/guide/can-i-get-a-fixed-ip-address",
    verified: D,
  },
  {
    id: "private.secure-compute",
    claim:
      "Secure Compute (Enterprise) gives Functions and builds private connectivity. This tool has NOT verified it for CDN rewrites, so no plan step depends on it.",
    source: "https://vercel.com/docs/networking/secure-compute",
    verified: null,
    tier: "Enterprise",
  },
  {
    id: "aws.oidc",
    claim:
      "Vercel OIDC federation lets a deployment assume an AWS IAM role with no stored AWS keys (IAM OIDC provider + role trust policy); available on all plans.",
    source: "https://vercel.com/docs/oidc/aws",
    verified: D,
    tier: "all plans",
  },
  {
    id: "aws.migration-guide",
    claim:
      "Vercel's AWS migration guidance keeps data services (RDS, S3, SQS) in AWS over OIDC, maps CloudFront + WAF to Vercel's CDN + Firewall, and calls for planned testing, DNS cutover and rollback.",
    source: "https://vercel.com/kb/guide/migrate-containers-from-aws-to-vercel",
    verified: D,
  },
  {
    id: "migration.incremental",
    claim:
      "Rewrites to external origins are a common way to migrate incrementally: old and new run side by side and sections move at your own pace, with an easy rollback.",
    source: "https://vercel.com/kb/guide/vercel-reverse-proxy-rewrites-external",
    verified: D,
  },
  {
    id: "middleware.routing",
    claim:
      "Vercel Routing Middleware works with any framework: a middleware.js or middleware.ts file at the project root runs before the CDN cache, on the Node.js runtime by default. It can answer a request itself or continue with next(), which can replace the request headers sent onward. Without a matcher it runs on every request, and each run is billed as Fluid compute.",
    source: "https://vercel.com/docs/routing-middleware",
    verified: "2026-12-19",
  },
  {
    id: "edge.routing-middleware",
    claim:
      "In Next.js 16 the former middleware file is named proxy.ts; request-time logic that lived in an edge function can be re-implemented there.",
    source: "https://nextjs.org/docs (bundled with next@16.5.1, node_modules/next/dist/docs)",
    verified: D,
  },
  {
    id: "aws.oac-only-own-distribution",
    claim:
      "An S3 bucket locked with Origin Access Control grants read access to the CloudFront service principal only for the distribution named in the bucket policy, so a Vercel rewrite cannot read it directly.",
    source:
      "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html",
    verified: D,
  },
  {
    id: "aws.s3-website-http-only",
    claim:
      "An S3 static-website endpoint supports HTTP only, so any proxy to it carries traffic unencrypted.",
    source:
      "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-https-cloudfront-to-s3-origin.html",
    verified: D,
  },
  {
    id: "aws.function-code-not-in-config",
    claim:
      "A distribution config lists edge functions by ARN and event type only; the function code is not in it. CloudFront Functions support viewer-request/response; origin-facing events need Lambda@Edge.",
    source: "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/associate-function.html",
    verified: D,
  },
  {
    id: "gateway.fallbacks",
    claim:
      "AI Gateway model fallbacks, tags and user attribution are set under providerOptions.gateway (models, tags, user).",
    source: "npm:@ai-sdk/gateway@4.0.166 type definitions",
    verified: D,
  },
];

export const CAPABILITY_IDS = new Set(CAPABILITIES.map((c) => c.id));

export function capability(id: string): Capability | undefined {
  return CAPABILITIES.find((c) => c.id === id);
}
