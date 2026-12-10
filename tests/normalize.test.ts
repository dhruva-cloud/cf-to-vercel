import { describe, expect, it } from "vitest";
import { normalizeDistribution, regionFromDomain, LIMITS } from "../src/lib/cloudfront/normalize";
import { ConfigError } from "../src/lib/cloudfront/types";
import {
  CUSTOM_POLICY,
  MANAGED_OPTIMIZED,
  behavior,
  customOrigin,
  distConfig,
  items,
  s3Origin,
  smallEstate,
  vpcOrigin,
} from "./helpers";

const norm = (c: unknown, resolved?: Record<string, { name?: string; minTtl?: number; defaultTtl?: number; maxTtl?: number }>) =>
  normalizeDistribution(c, { resolvedCachePolicies: resolved });

describe("input shapes", () => {
  const cfg = smallEstate();

  it("accepts get-distribution-config output", () => {
    const { dist } = norm(cfg);
    expect(dist.behaviors.map((b) => b.id)).toEqual(["b0", "b1", "default"]);
    expect(dist.id).toBeUndefined();
  });

  it("accepts get-distribution output and keeps the id and domain", () => {
    const { dist } = norm({ Distribution: { Id: "E123", DomainName: "d111.cloudfront.net", DistributionConfig: cfg.DistributionConfig } });
    expect(dist.id).toBe("E123");
    expect(dist.domainName).toBe("d111.cloudfront.net");
    expect(dist.behaviors).toHaveLength(3);
  });

  it("accepts a bare DistributionConfig", () => {
    const { dist } = norm(cfg.DistributionConfig);
    expect(dist.origins).toHaveLength(3);
  });

  it("rejects non-objects and configs without origins or a default behavior", () => {
    expect(() => norm("nope")).toThrow(ConfigError);
    expect(() => norm([])).toThrow(ConfigError);
    expect(() => norm({ DistributionConfig: {} })).toThrow(/No origins/);
    expect(() => norm({ Origins: items([s3Origin("a", "b.s3.amazonaws.com")]) })).toThrow(/DefaultCacheBehavior/);
  });
});

describe("origin classification", () => {
  const kind = (o: unknown) =>
    norm(distConfig({ origins: [o], default: behavior({ origin: (o as { Id: string }).Id }) })).dist.origins[0].kind;

  it.each([
    ["s3-oac", s3Origin("o", "b.s3.us-east-1.amazonaws.com", { oac: "E1" })],
    ["s3-oai", s3Origin("o", "b.s3.us-east-1.amazonaws.com", { oai: "origin-access-identity/cloudfront/E1" })],
    ["s3-public", s3Origin("o", "b.s3.us-east-1.amazonaws.com")],
    ["s3-website", customOrigin("o", "b.s3-website-us-east-1.amazonaws.com", { protocol: "http-only" })],
    ["alb", customOrigin("o", "x-1.us-west-2.elb.amazonaws.com")],
    ["api-gateway", customOrigin("o", "abc.execute-api.eu-west-1.amazonaws.com")],
    ["lambda-url", customOrigin("o", "abcdefghijklmnopqrstuvwxyz123456.lambda-url.us-east-1.on.aws")],
    ["vpc-origin", vpcOrigin("o")],
    ["custom-http", customOrigin("o", "origin.example.org")],
  ] as const)("%s", (expected, origin) => {
    expect(kind(origin)).toBe(expected);
  });

  it("derives the AWS region from the hostname, and gives up on global endpoints", () => {
    expect(regionFromDomain("x.execute-api.eu-west-1.amazonaws.com")).toBe("eu-west-1");
    expect(regionFromDomain("x-1.us-west-2.elb.amazonaws.com")).toBe("us-west-2");
    expect(regionFromDomain("b.s3.ap-south-1.amazonaws.com")).toBe("ap-south-1");
    expect(regionFromDomain("b.s3-website-us-east-1.amazonaws.com")).toBe("us-east-1");
    expect(regionFromDomain("b.s3.amazonaws.com")).toBeUndefined();
    expect(regionFromDomain("origin.example.org")).toBeUndefined();
  });
});

describe("secrets and structure", () => {
  it("keeps custom header NAMES and never their values", () => {
    const { dist } = norm(smallEstate());
    const web = dist.origins.find((o) => o.id === "web");
    expect(web?.customHeaderNames).toEqual(["X-Origin-Verify"]);
    expect(JSON.stringify(dist)).not.toContain("x-secret-value-do-not-leak");
  });

  it("flags edge functions, signed behaviors and write methods", () => {
    const { dist } = norm(
      distConfig({
        origins: [s3Origin("a", "b.s3.us-east-1.amazonaws.com", { oac: "E1" })],
        behaviors: [
          behavior({ pattern: "/fn/*", origin: "a", cfFunction: "gate-ips" }),
          behavior({ pattern: "/le/*", origin: "a", lambdaEdge: "resize" }),
          behavior({ pattern: "/sig/*", origin: "a", signed: true }),
        ],
        default: behavior({ origin: "a", methods: ["GET", "HEAD", "POST"] }),
      }),
    );
    expect(dist.behaviors[0].edgeFunctions).toEqual([{ kind: "cloudfront-function", eventType: "viewer-request", name: "gate-ips" }]);
    expect(dist.behaviors[1].edgeFunctions).toEqual([{ kind: "lambda-edge", eventType: "origin-request", name: "resize" }]);
    expect(dist.behaviors[2].signed).toBe(true);
    expect(dist.behaviors[3].allowedMethods).toContain("POST");
  });

  it("reads geo restrictions, WAF, custom errors and aliases", () => {
    const { dist } = norm(
      distConfig({
        origins: [customOrigin("o", "origin.example.org")],
        default: behavior({ origin: "o" }),
        aliases: ["a.example.com"],
        waf: "arn:aws:wafv2:us-east-1:111122223333:global/webacl/demo/abc",
        geo: { type: "whitelist", countries: ["US", "CA"] },
        errors: [{ code: 404, page: "/404.html" }],
      }),
    );
    expect(dist.geo).toEqual({ type: "whitelist", countries: ["US", "CA"] });
    expect(dist.wafAclArn).toContain("webacl");
    expect(dist.customErrors[0]).toMatchObject({ code: 404, pagePath: "/404.html" });
    expect(dist.aliases).toEqual(["a.example.com"]);
  });
});

describe("cache policies", () => {
  const one = (policy: string, resolved?: Record<string, { name?: string; minTtl?: number; defaultTtl?: number; maxTtl?: number }>) =>
    norm(
      distConfig({ origins: [customOrigin("o", "origin.example.org")], default: behavior({ origin: "o", cachePolicyId: policy }) }),
      resolved,
    );

  it("knows the verified managed policies", () => {
    const b = one(MANAGED_OPTIMIZED).dist.behaviors[0];
    expect(b.cache).toMatchObject({ source: "managed", minTtl: 1, defaultTtl: 86400, maxTtl: 31536000 });
  });

  it("never guesses an unknown policy: TTLs stay unknown and a warning is raised", () => {
    const r = one(CUSTOM_POLICY);
    expect(r.dist.behaviors[0].cache.source).toBe("unknown");
    expect(r.dist.behaviors[0].cache.defaultTtl).toBeUndefined();
    expect(r.warnings.join(" ")).toMatch(/TTLs are unknown/);
  });

  it("uses a policy resolved from AWS when one is supplied", () => {
    const r = one(CUSTOM_POLICY, { [CUSTOM_POLICY]: { name: "store-policy", minTtl: 0, defaultTtl: 300, maxTtl: 600 } });
    expect(r.dist.behaviors[0].cache).toMatchObject({ source: "resolved", defaultTtl: 300 });
  });

  it("reads legacy TTL fields when there is no policy", () => {
    const r = norm(
      distConfig({ origins: [customOrigin("o", "origin.example.org")], default: behavior({ origin: "o", legacyTtl: { min: 0, def: 60, max: 120 } }) }),
    );
    expect(r.dist.behaviors[0].cache).toMatchObject({ source: "legacy", defaultTtl: 60 });
  });
});

describe("limits and consistency", () => {
  it("rejects a behavior that targets an undefined origin", () => {
    expect(() =>
      norm(distConfig({ origins: [customOrigin("o", "origin.example.org")], default: behavior({ origin: "ghost" }) })),
    ).toThrow(/not defined in Origins/);
  });

  it("rejects configs beyond the demo limits", () => {
    const many = Array.from({ length: LIMITS.maxBehaviors }, (_, i) => behavior({ pattern: `/p${i}/*`, origin: "o" }));
    expect(() =>
      norm(distConfig({ origins: [customOrigin("o", "origin.example.org")], behaviors: many, default: behavior({ origin: "o" }) })),
    ).toThrow(/larger than this demo accepts/);
  });
});
