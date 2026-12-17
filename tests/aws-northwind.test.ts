import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLOUDFRONT_FUNCTIONS,
  LAMBDA_FUNCTIONS,
  PLACEHOLDERS,
  sandboxConfig,
  type SandboxIds,
} from "../aws/northwind/sandbox";
import { assess } from "../src/lib/engine/assess";
import { SCENARIOS, assessInputFor } from "../src/lib/scenarios";

/**
 * scripts/aws-northwind.ts creates the three tiers in a sandbox AWS account. It cannot run against AWS from
 * the build environment, so these tests check offline what decides whether the sandbox copies are faithful:
 * the configs the script would create, and the policy files it uploads.
 */

const dir = join(__dirname, "..", "aws", "northwind");
const json = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));

const NAMES = ["nw-html-5m", "nw-html-cohort-keyed", "nw-pages-origin", "nw-security-headers", "nw-lookbook-signers", "nw-snapshot-oac", "nw-lookbook-oac"];
const fake: SandboxIds = {
  ids: Object.fromEntries(NAMES.map((n, i) => [n, n.endsWith("-oac") ? `E3SANDBOX${i}ABC` : `00000000-1111-2222-3333-00000000000${i}`])),
  arns: {
    "nw-edge-request": "arn:aws:cloudfront::123456789012:function/nw-edge-request",
    "nw-edge-response": "arn:aws:cloudfront::123456789012:function/nw-edge-response",
    "nw-session-check": "arn:aws:lambda:us-east-1:123456789012:function:nw-session-check:1",
    "nw-lookbook-watermark": "arn:aws:lambda:us-east-1:123456789012:function:nw-lookbook-watermark:1",
  },
  buckets: { snapshot: "northwind-outfitters-snapshot-123456789012", lookbook: "northwind-outfitters-lookbook-123456789012" },
};

/** The resolved policies a live read of the sandbox copy would return, keyed by the sandbox ids. */
function liveResolved(tier: (typeof SCENARIOS)[number]) {
  const swap = (placeholders: Record<string, string>, src: Record<string, unknown> = {}) =>
    Object.fromEntries(Object.entries(src).map(([id, v]) => [fake.ids[placeholders[id]] ?? id, v]));
  return {
    resolvedCachePolicies: swap(PLACEHOLDERS.cachePolicies, tier.resolved?.cachePolicies) as never,
    resolvedResponseHeadersPolicies: swap(PLACEHOLDERS.responseHeadersPolicies, tier.resolved?.responseHeadersPolicies),
  };
}

describe("the Northwind sandbox configs", () => {
  for (const tier of SCENARIOS) {
    describe(tier.id, () => {
      const cfg = sandboxConfig(tier.config, fake);
      const text = JSON.stringify(cfg);

      it("are disabled, with no custom domain, no ACM certificate and no WAF web ACL", () => {
        expect(cfg.Enabled).toBe(false);
        expect(cfg.Aliases).toEqual({ Quantity: 0 });
        expect(cfg.ViewerCertificate).toEqual({ CloudFrontDefaultCertificate: true });
        expect(cfg.WebACLId).toBe("");
        expect(text).not.toMatch(/arn:aws:acm|arn:aws:wafv2/);
      });

      it("keep no placeholder account, id or bucket, and leave out empty optional ids", () => {
        expect(text).not.toContain("111122223333");
        for (const p of [...Object.keys(PLACEHOLDERS.cachePolicies), ...Object.keys(PLACEHOLDERS.keyGroups), ...Object.keys(PLACEHOLDERS.buckets)]) {
          expect(text, p).not.toContain(p);
        }
        expect(text).not.toMatch(/"(OriginRequestPolicyId|ResponseHeadersPolicyId)":""/);
      });

      it("assess the same as the bundled tier, path by path", async () => {
        const bundled = await assess(assessInputFor(tier));
        const sandbox = await assess({ config: cfg, note: tier.note, ...liveResolved(tier) });
        const verdicts = (a: typeof bundled) => a.rows.map((r) => [r.pattern, a.verdicts.find((v) => v.rowId === r.id)?.treatment]);
        expect(verdicts(sandbox)).toEqual(verdicts(bundled));
        expect(sandbox.meta.warnings).toEqual(bundled.meta.warnings);
        expect(sandbox.invariants.filter((i) => !i.ok)).toEqual([]);
      });
    });
  }

  it("tier 3 keeps failover, Origin Shield, the signed lookbook path and both Lambda@Edge functions", async () => {
    const t3 = SCENARIOS.find((s) => s.id === "northwind-tier3")!;
    const a = await assess({ config: sandboxConfig(t3.config, fake), note: "", ...liveResolved(t3) });
    const by = new Map(a.dist.behaviors.map((b) => [b.pattern, b]));
    expect(by.get("/product/*")?.failover?.members).toEqual(["nw-app", "nw-snapshot"]);
    expect(a.dist.origins.find((o) => o.id === "nw-app")?.shield).toEqual({ region: "us-east-1" });
    expect(by.get("/lookbook/*")).toMatchObject({ signed: true });
    expect(a.dist.behaviors.flatMap((b) => b.edgeFunctions).filter((f) => f.kind === "lambda-edge").map((f) => f.name).sort()).toEqual([
      "nw-lookbook-watermark",
      "nw-session-check",
    ]);
    // The only distribution-level control dropped is the WAF web ACL.
    expect(a.dist.wafAclArn).toBeUndefined();
  });

  it("refuses to build a config that would point at a resource the script did not create", () => {
    const t2 = SCENARIOS.find((s) => s.id === "northwind-tier2")!;
    const arns = Object.fromEntries(Object.entries(fake.arns).filter(([k]) => k !== "nw-session-check"));
    expect(() => sandboxConfig(t2.config, { ...fake, arns })).toThrow(/nw-session-check/);
  });

  it("use a real app origin domain when one is given, in place of either placeholder host", () => {
    for (const s of SCENARIOS) {
      const text = JSON.stringify(sandboxConfig(s.config, { ...fake, appOriginDomain: "fn0example.lambda-url.us-east-1.on.aws" }));
      expect(text, s.id).toContain('"DomainName":"fn0example.lambda-url.us-east-1.on.aws"');
      for (const p of PLACEHOLDERS.appOrigins) expect(text, s.id).not.toContain(p);
    }
  });
});

describe("the files the sandbox script uploads", () => {
  it("cache policies match the names and TTLs the bundled tiers resolve, so a live read gives the same TTLs", () => {
    const resolved = Object.assign({}, ...SCENARIOS.map((s) => s.resolved?.cachePolicies ?? {})) as Record<string, { name: string; minTtl: number; defaultTtl: number; maxTtl: number }>;
    for (const [placeholder, name] of Object.entries(PLACEHOLDERS.cachePolicies)) {
      const policy = json(`policies/${name}.cache-policy.json`);
      expect(policy.Name).toBe(name);
      expect(resolved[placeholder].name).toBe(name);
      expect([policy.MinTTL, policy.DefaultTTL, policy.MaxTTL]).toEqual([resolved[placeholder].minTtl, resolved[placeholder].defaultTtl, resolved[placeholder].maxTtl]);
    }
  });

  it("the cohort-keyed cache policy keys on the header the request function sets", () => {
    const policy = json("policies/nw-html-cohort-keyed.cache-policy.json");
    expect(policy.ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig.Headers.Items).toEqual(["x-nw-cohort"]);
    expect(readFileSync(join(dir, "functions", "nw-edge-request.js"), "utf8")).toContain('request.headers["x-nw-cohort"]');
  });

  it("every function the tiers name has code to upload", () => {
    for (const name of CLOUDFRONT_FUNCTIONS) expect(readFileSync(join(dir, "functions", `${name}.js`), "utf8")).toMatch(/function handler\(event\)/);
    for (const name of LAMBDA_FUNCTIONS) expect(readFileSync(join(dir, "lambda", name, "index.mjs"), "utf8")).toMatch(/export const handler/);
    const named = JSON.stringify(SCENARIOS.map((s) => s.config)).match(/function[/:](nw-[a-z-]+)/g)?.map((m) => m.slice(9)) ?? [];
    expect([...new Set(named)].sort()).toEqual([...CLOUDFRONT_FUNCTIONS, ...LAMBDA_FUNCTIONS].sort());
  });

  it("Quantity fields match their lists in every policy file (CloudFront rejects a mismatch)", () => {
    const check = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(check);
      if (!v || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      if (Array.isArray(o.Items)) expect(o.Quantity).toBe(o.Items.length);
      Object.values(o).forEach(check);
    };
    for (const f of ["policies/nw-html-5m.cache-policy.json", "policies/nw-html-cohort-keyed.cache-policy.json", "policies/nw-pages-origin.origin-request-policy.json"]) check(json(f));
    for (const s of SCENARIOS) check(sandboxConfig(s.config, fake));
  });
});
