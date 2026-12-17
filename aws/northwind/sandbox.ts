/**
 * Turns a bundled Northwind tier into the distribution config that `scripts/aws-northwind.ts` creates in a
 * sandbox AWS account. Pure, so it is tested offline (tests/aws-northwind.test.ts).
 *
 * The bundled tiers name resources by placeholder ids (account 111122223333, made-up policy ids). Here every
 * placeholder is swapped for the id of the resource the script created, by resource name. What cannot exist
 * in a free sandbox is dropped and listed in SANDBOX_DIFFERENCES:
 *  - the custom domain names and their ACM certificate (the default *.cloudfront.net name is used),
 *  - the WAF web ACL on tier 3 (a web ACL is charged monthly even with no traffic).
 * The distribution is created disabled, so it serves no traffic.
 */

/** Placeholder id in the bundled tiers -> the name of the resource that replaces it. */
export const PLACEHOLDERS = {
  cachePolicies: {
    "7a1c0d2e-5b3f-4c8a-9e61-0b2d4f6a8c10": "nw-html-5m",
    "9d4e6f81-2a3b-4c5d-8e7f-1a2b3c4d5e6f": "nw-html-cohort-keyed",
  },
  originRequestPolicies: {
    "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9": "nw-pages-origin",
  },
  responseHeadersPolicies: {
    "c3b2a190-8d7e-4f6a-9b5c-0d1e2f3a4b5c": "nw-security-headers",
  },
  keyGroups: {
    "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d": "nw-lookbook-signers",
  },
  originAccessControls: {
    E2NWSNAPSHOT01: "nw-snapshot-oac",
    E2NWLOOKBOOK01: "nw-lookbook-oac",
  },
  /** Bucket host in the bundled tier -> the role of the bucket. Real bucket names carry the account id. */
  buckets: {
    "northwind-outfitters-snapshot.s3.us-east-1.amazonaws.com": "snapshot",
    "northwind-outfitters-lookbook.s3.us-east-1.amazonaws.com": "lookbook",
  },
  /** The app origin's host: a made-up Lambda function URL in tier 1, a `.example` host in tiers 2 and 3. */
  appOrigins: ["abcd1234efgh5678abcd1234efgh5678.lambda-url.us-east-1.on.aws", "origin.northwind-outfitters.example"],
} as const;

export const CLOUDFRONT_FUNCTIONS = ["nw-edge-request", "nw-edge-response"] as const;
export const LAMBDA_FUNCTIONS = ["nw-session-check", "nw-lookbook-watermark"] as const;

export const SANDBOX_DIFFERENCES = [
  "No custom domain names: the bundled tiers' aliases need a certificate for a domain you own, so the sandbox copies use their *.cloudfront.net names.",
  "No WAF web ACL on tier 3: a web ACL is charged monthly even with no traffic.",
  "Created disabled: the distributions serve no traffic.",
  "The edge function code is synthetic. The watermark function passes requests through; the tool reads configuration, never code.",
];

export interface SandboxIds {
  /** Resource name (cache policy, origin request policy, response headers policy, key group, OAC) -> its id. */
  ids: Record<string, string>;
  /** CloudFront Function name -> its ARN; Lambda function name -> its published version ARN. */
  arns: Record<string, string>;
  buckets: { snapshot: string; lookbook: string };
  /** Domain name for the app origin, such as a Lambda function URL host. The bundled placeholder host is used unless the caller has a real one. */
  appOriginDomain?: string;
}

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);

function need(map: Record<string, string>, key: string, what: string): string {
  const v = map[key];
  if (!v) throw new Error(`No ${what} named "${key}" was created, so the sandbox config cannot refer to it.`);
  return v;
}

function swap(placeholders: Record<string, string>, id: unknown, ids: Record<string, string>, what: string): unknown {
  if (typeof id !== "string" || !(id in placeholders)) return id;
  return need(ids, placeholders[id], what);
}

/** The DistributionConfig to create for one tier. Accepts the bundled `{ ETag, DistributionConfig }` shape. */
export function sandboxConfig(bundled: unknown, s: SandboxIds): Raw {
  const src = isObj(bundled) && isObj(bundled.DistributionConfig) ? bundled.DistributionConfig : bundled;
  if (!isObj(src)) throw new Error("Not a distribution config.");
  const cfg = structuredClone(src);

  const origins = isObj(cfg.Origins) && Array.isArray(cfg.Origins.Items) ? (cfg.Origins.Items as Raw[]) : [];
  for (const o of origins) {
    if ((PLACEHOLDERS.appOrigins as readonly unknown[]).includes(o.DomainName) && s.appOriginDomain) o.DomainName = s.appOriginDomain;
    const bucket = PLACEHOLDERS.buckets[o.DomainName as keyof typeof PLACEHOLDERS.buckets];
    if (bucket) o.DomainName = `${s.buckets[bucket]}.s3.us-east-1.amazonaws.com`;
    o.OriginAccessControlId = swap(PLACEHOLDERS.originAccessControls, o.OriginAccessControlId, s.ids, "origin access control");
  }

  const behaviors: Raw[] = [];
  if (isObj(cfg.DefaultCacheBehavior)) behaviors.push(cfg.DefaultCacheBehavior);
  if (isObj(cfg.CacheBehaviors) && Array.isArray(cfg.CacheBehaviors.Items)) behaviors.push(...(cfg.CacheBehaviors.Items as Raw[]));
  for (const b of behaviors) {
    b.CachePolicyId = swap(PLACEHOLDERS.cachePolicies, b.CachePolicyId, s.ids, "cache policy");
    b.OriginRequestPolicyId = swap(PLACEHOLDERS.originRequestPolicies, b.OriginRequestPolicyId, s.ids, "origin request policy");
    b.ResponseHeadersPolicyId = swap(PLACEHOLDERS.responseHeadersPolicies, b.ResponseHeadersPolicyId, s.ids, "response headers policy");
    // An empty optional id is how get-distribution-config prints "none"; create-distribution wants the key left out.
    for (const k of ["OriginRequestPolicyId", "ResponseHeadersPolicyId", "RealtimeLogConfigArn"]) if (b[k] === "") delete b[k];

    if (isObj(b.TrustedKeyGroups) && Array.isArray(b.TrustedKeyGroups.Items)) {
      b.TrustedKeyGroups.Items = b.TrustedKeyGroups.Items.map((id) => swap(PLACEHOLDERS.keyGroups, id, s.ids, "key group"));
    }
    if (isObj(b.FunctionAssociations) && Array.isArray(b.FunctionAssociations.Items)) {
      for (const f of b.FunctionAssociations.Items as Raw[]) {
        const name = String(f.FunctionARN).split("function/")[1] ?? "";
        f.FunctionARN = need(s.arns, name, "CloudFront Function");
      }
    }
    if (isObj(b.LambdaFunctionAssociations) && Array.isArray(b.LambdaFunctionAssociations.Items)) {
      for (const f of b.LambdaFunctionAssociations.Items as Raw[]) {
        const name = String(f.LambdaFunctionARN).split(":function:")[1]?.split(":")[0] ?? "";
        f.LambdaFunctionARN = need(s.arns, name, "Lambda function");
      }
    }
  }

  cfg.Aliases = { Quantity: 0 };
  cfg.ViewerCertificate = { CloudFrontDefaultCertificate: true };
  cfg.WebACLId = "";
  cfg.Enabled = false;
  cfg.Logging = { Enabled: false, IncludeCookies: false, Bucket: "", Prefix: "" };

  const text = JSON.stringify(cfg);
  const left = [
    "111122223333",
    ...Object.keys(PLACEHOLDERS.cachePolicies),
    ...Object.keys(PLACEHOLDERS.originRequestPolicies),
    ...Object.keys(PLACEHOLDERS.responseHeadersPolicies),
    ...Object.keys(PLACEHOLDERS.keyGroups),
    ...Object.keys(PLACEHOLDERS.originAccessControls),
    ...Object.keys(PLACEHOLDERS.buckets),
  ].filter((p) => text.includes(p));
  if (left.length) throw new Error(`Placeholders left in the sandbox config: ${left.join(", ")}`);
  return cfg;
}
