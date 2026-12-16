import { describe, expect, it } from "vitest";
import { assess } from "../src/lib/engine/assess";
import type { Assessment } from "../src/lib/engine/types";
import { SCENARIOS, assessInputFor, getScenario } from "../src/lib/scenarios";
import key1 from "../data/keys/northwind-tier1.json";
import key2 from "../data/keys/northwind-tier2.json";
import key3 from "../data/keys/northwind-tier3.json";

/**
 * The three Northwind presets are the demo path: switching tiers must show what each addition changes.
 * These tests pin down that "tier N is tier N-1 plus more" really holds, and what each tier is for.
 */
const IDS = ["northwind-tier1", "northwind-tier2", "northwind-tier3"] as const;
const HTML = ["/product/*", "/category/*", "*"];

const run = (id: string): Promise<Assessment> => assess({ ...assessInputFor(getScenario(id)!) });
const rowsByPattern = (a: Assessment) => new Map(a.dist.behaviors.map((b) => [b.pattern, b]));

describe("the Northwind presets", () => {
  it("come first in the example list, in tier order", () => {
    expect(SCENARIOS.slice(0, 3).map((s) => s.id)).toEqual([...IDS]);
  });

  it("keep every earlier path with the same row id, and keep the default behavior last", async () => {
    const [t1, t2, t3] = await Promise.all(IDS.map(run));
    const idOf = (a: Assessment) => new Map(a.rows.map((r) => [r.pattern, r.id]));
    for (const [lower, higher] of [[t1, t2], [t2, t3]] as const) {
      const h = idOf(higher);
      for (const r of lower.rows) expect(h.get(r.pattern), r.pattern).toBe(r.id);
      expect(higher.rows.at(-1)?.id).toBe("default");
    }
    expect(t3.rows.map((r) => r.pattern)).toEqual([
      "/_next/static/*",
      "/img/*",
      "/api/*",
      "/product/*",
      "/category/*",
      "/account/*",
      "/lookbook/*",
      "*",
    ]);
  });

  it("tier 1 is configuration only: routing, geo, caching and a headers policy, with nothing to review", async () => {
    const a = await run("northwind-tier1");
    for (const b of a.dist.behaviors) {
      expect(b.edgeFunctions, b.pattern).toEqual([]);
      expect(b.failover, b.pattern).toBeUndefined();
      expect(b.signed, b.pattern).toBe(false);
    }
    expect(a.dist.origins.map((o) => [o.id, o.shield])).toEqual([["nw-app", undefined]]);
    expect(a.dist.wafAclArn).toBeUndefined();
    expect(a.dist.geo).toEqual({ type: "blacklist", countries: ["CU", "IR", "KP", "SY"] });

    // The headers policy is on the three page paths and has been read, not just named.
    const by = rowsByPattern(a);
    for (const p of HTML) expect(by.get(p)?.responseHeaders?.headers?.map((h) => h.key), p).toHaveLength(5);
    for (const p of ["/_next/static/*", "/img/*", "/api/*"]) expect(by.get(p)?.responseHeaders, p).toBeUndefined();
    // The page cache policy was resolved too, so no TTL is flagged as unknown.
    expect(by.get("/product/*")?.cache).toMatchObject({ source: "resolved", policyName: "nw-html-5m", defaultTtl: 300 });
    expect(a.meta.warnings).toEqual([]);

    expect(a.plan.counts).toEqual({ moves: 0, proxied: 6, stays: 0, decide: 0 });
    expect(a.plan.todos).toEqual([]);
    expect(a.plan.firewall.map((f) => f.id)).toEqual(["geo-restriction"]);
    expect(a.invariants.filter((i) => !i.ok)).toEqual([]);
  });

  it("tier 1 turns the headers policy into one catch-all headers entry, not three copies", async () => {
    const a = await run("northwind-tier1");
    const entries = a.plan.vercelJson.headers as { source: string; headers: { key: string }[] }[];
    expect(entries.map((e) => e.source)).toEqual(["/api/:path*", "/:path*"]);
    expect(entries[0].headers.map((h) => h.key)).toEqual(["x-vercel-enable-rewrite-caching"]);
    expect(entries[1].headers.map((h) => h.key)).toEqual([
      "X-Content-Type-Options",
      "Referrer-Policy",
      "Strict-Transport-Security",
      "Permissions-Policy",
      "Content-Security-Policy-Report-Only",
    ]);
    expect(a.plan.notes.join("\n")).toMatch(/catch-all source matches every path, including paths that other CloudFront behaviors served/);
  });

  it("tier 2 adds two CloudFront Functions on the page paths and a Lambda@Edge session check on /account/*", async () => {
    const [t1, t2] = await Promise.all([run("northwind-tier1"), run("northwind-tier2")]);
    expect(t2.dist.origins).toEqual(t1.dist.origins);
    expect(t2.dist.geo).toEqual(t1.dist.geo);
    expect(t2.dist.aliases).toEqual(t1.dist.aliases);
    const by = rowsByPattern(t2);
    for (const p of HTML) {
      expect(by.get(p)?.edgeFunctions.map((f) => [f.kind, f.eventType, f.name]), p).toEqual([
        ["cloudfront-function", "viewer-request", "nw-edge-request"],
        ["cloudfront-function", "viewer-response", "nw-edge-response"],
      ]);
      expect(by.get(p)?.cache.policyName, p).toBe("nw-html-cohort-keyed");
    }
    for (const p of ["/_next/static/*", "/img/*", "/api/*"]) expect(by.get(p)?.edgeFunctions, p).toEqual([]);
    expect(by.get("/account/*")?.edgeFunctions.map((f) => [f.kind, f.eventType, f.name])).toEqual([
      ["lambda-edge", "viewer-request", "nw-session-check"],
    ]);
    expect(by.get("/account/*")).toMatchObject({ originId: "nw-app", signed: false });

    // The tool cannot see function code, so the page rows and /account/* wait for a person; the rest still proxy.
    expect(t2.plan.counts).toEqual({ moves: 0, proxied: 3, stays: 0, decide: 4 });
    expect(t2.rows.filter((r) => r.ruleDefault === "decide").map((r) => r.pattern)).toEqual([
      "/product/*",
      "/category/*",
      "/account/*",
      "*",
    ]);
    // A session check can be rebuilt in the app (middleware), and it is not a viewer-request CloudFront Function,
    // so it is not offered as a Firewall rule.
    expect(t2.rows.find((r) => r.pattern === "/account/*")?.options.map((o) => o.id)).toEqual(["keep-in-aws", "recreate-in-app"]);
    expect(t2.rows.find((r) => r.id === "b3")?.options.map((o) => o.id)).toEqual(["keep-in-aws", "recreate-in-app"]); // a response function is not a firewall rule
    expect(t2.invariants.filter((i) => !i.ok)).toEqual([]);
  });

  it("tier 3 adds what has no one-to-one Vercel equivalent: failover, Origin Shield, signed URLs with a Lambda@Edge watermark, and a WAF ACL", async () => {
    const a = await run("northwind-tier3");
    const by = rowsByPattern(a);
    const origins = new Map(a.dist.origins.map((o) => [o.id, o]));

    for (const p of HTML) {
      expect(by.get(p)?.failover, p).toEqual({
        groupId: "nw-html-failover",
        members: ["nw-app", "nw-snapshot"],
        statusCodes: [500, 502, 503, 504],
      });
      expect(by.get(p)?.originId, p).toBe("nw-app");
    }
    expect(origins.get("nw-app")?.shield).toEqual({ region: "us-east-1" });
    expect(by.get("/account/*")?.edgeFunctions.map((f) => [f.kind, f.name])).toEqual([["lambda-edge", "nw-session-check"]]);
    expect(by.get("/lookbook/*")).toMatchObject({ signed: true, originId: "nw-lookbook" });
    expect(by.get("/lookbook/*")?.edgeFunctions.map((f) => [f.kind, f.eventType, f.name])).toEqual([
      ["lambda-edge", "origin-response", "nw-lookbook-watermark"],
    ]);
    expect(origins.get("nw-lookbook")?.kind).toBe("s3-oac");
    expect(a.dist.wafAclArn).toMatch(/webacl\/northwind-edge-acl/);

    expect(a.plan.counts).toEqual({ moves: 0, proxied: 3, stays: 0, decide: 5 });
    expect(a.plan.firewall.map((f) => f.id)).toEqual(["port-waf", "geo-restriction"]);
    // Both S3 origins are still in use while their rows wait for a decision.
    expect(a.plan.retiredOrigins).toEqual([]);
    const risks = a.plan.risks.join("\n");
    expect(risks).toMatch(/failover from "nw-app" to "nw-snapshot"/);
    expect(risks).toMatch(/Origin Shield has no counterpart/);
    expect(risks).toMatch(/Lambda@Edge logic cannot be expressed as a Firewall rule/);
    expect(risks).toMatch(/Signed URLs or cookies are checked by CloudFront/);
    expect(a.invariants.filter((i) => !i.ok)).toEqual([]);
  });

  it("the Origin Shield and failover risks are shared across rows instead of repeated per path", async () => {
    const a = await run("northwind-tier3");
    const shield = a.plan.risks.filter((r) => /Origin Shield has no counterpart/.test(r));
    expect(shield).toHaveLength(1);
    expect(shield[0].startsWith("[/_next/static/*, /img/*, /api/*] ")).toBe(true);
    const failover = a.plan.risks.filter((r) => /automatic failover/.test(r));
    expect(failover).toHaveLength(1);
    expect(failover[0].startsWith("[/product/*, /category/*, *] ")).toBe(true);
  });

  it("each answer key lists exactly the rows of its tier", async () => {
    for (const [id, key] of [["northwind-tier1", key1], ["northwind-tier2", key2], ["northwind-tier3", key3]] as const) {
      const a = await run(id);
      expect(Object.keys(key.rows).sort(), id).toEqual(a.rows.map((r) => r.id).sort());
    }
  });
});

describe("the Northwind presets and the standing constraints", () => {
  it("name no employer product and carry no real account, secret or host", () => {
    const text = JSON.stringify([IDS.map((id) => getScenario(id)), key1, key2, key3]);
    expect(text).not.toMatch(/akamai|edgeworker|edge worker/i);
    expect(text).not.toMatch(/AKIA[0-9A-Z]{16}|-----BEGIN/);
    for (const id of IDS) {
      const hosts = JSON.stringify(getScenario(id)!.config).match(/"DomainName": ?"[^"]+"/g) ?? [];
      for (const h of hosts) expect(h, id).toMatch(/\.example"|\.s3\.us-east-1\.amazonaws\.com"/);
    }
  });
});
