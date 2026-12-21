import { describe, expect, it } from "vitest";
import { assess } from "../src/lib/engine/assess";
import type { Assessment } from "../src/lib/engine/types";
import { NORTHWIND, assessInputFor } from "../src/lib/scenarios";
import key from "../data/keys/northwind.json";

/**
 * The Northwind storefront is the one distribution this tool was built against: the customer overview and the
 * evals are generated from it. These tests pin down what it contains and what the tool makes of it.
 */
const HTML = ["/product/*", "/category/*", "*"];

const run = (): Promise<Assessment> => assess({ ...assessInputFor(NORTHWIND) });
const rowsByPattern = (a: Assessment) => new Map(a.dist.behaviors.map((b) => [b.pattern, b]));

describe("the Northwind storefront", () => {
  it("is routing, geo, caching and a headers policy, plus one viewer-request function on the default behavior", async () => {
    const a = await run();
    expect(a.rows.map((r) => r.pattern)).toEqual(["/_next/static/*", "/img/*", "/api/*", "/product/*", "/category/*", "*"]);
    const by = rowsByPattern(a);
    for (const b of a.dist.behaviors) {
      expect(b.failover, b.pattern).toBeUndefined();
      expect(b.signed, b.pattern).toBe(false);
      if (b.pattern !== "*") expect(b.edgeFunctions, b.pattern).toEqual([]);
    }
    expect(by.get("*")?.edgeFunctions.map((f) => [f.kind, f.eventType, f.name])).toEqual([
      ["cloudfront-function", "viewer-request", "nw-viewer-request"],
    ]);
    // The origin is a Lambda function URL, and there is no custom domain: visitors use the cloudfront.net name.
    expect(a.dist.origins.map((o) => [o.id, o.kind, o.shield])).toEqual([["nw-app", "lambda-url", undefined]]);
    expect(a.dist.aliases).toEqual([]);
    expect(a.dist.wafAclArn).toBeUndefined();
    expect(a.dist.geo).toEqual({ type: "blacklist", countries: ["CU", "IR", "KP", "SY"] });

    // The headers policy is on the three page paths and has been read, not just named.
    for (const p of HTML) expect(by.get(p)?.responseHeaders?.headers?.map((h) => h.key), p).toHaveLength(5);
    for (const p of ["/_next/static/*", "/img/*", "/api/*"]) expect(by.get(p)?.responseHeaders, p).toBeUndefined();
    // The page cache policy was resolved too, so no TTL is flagged as unknown.
    expect(by.get("/product/*")?.cache).toMatchObject({ source: "resolved", policyName: "nw-html-5m", defaultTtl: 300 });
    expect(a.meta.warnings).toEqual([]);
  });

  it("is proxied path by path, with the function carried over as middleware and nothing left to decide", async () => {
    const a = await run();
    expect(a.plan.counts).toEqual({ moves: 0, proxied: 6, stays: 0, decide: 0 });
    expect(a.verdicts.every((v) => v.option === "proxy-via-rewrite")).toBe(true);
    expect(a.plan.middleware?.functions).toEqual(["nw-viewer-request"]);
    // The one thing left to do: the cloudfront.net name cannot move, so the site needs a domain on Vercel.
    // No dedicated hostname is made, so there is no placeholder base domain to replace.
    expect(a.plan.todos).toHaveLength(1);
    expect(a.plan.todos[0]).toMatch(/^The distribution has no alternate domain name, so visitors use its cloudfront\.net name/);
    const steps = a.plan.rollout.map((r) => r.title);
    expect(steps).toContain("Check the middleware against CloudFront");
    expect(steps).toContain("Move visitors to the new address");
    expect(steps).not.toContain("Lower DNS TTL, then cut over one hostname");
    expect(a.plan.firewall.map((f) => f.id)).toEqual(["geo-restriction"]);
    expect(a.plan.retiredOrigins).toEqual([]);
    expect(a.invariants.filter((i) => !i.ok)).toEqual([]);
  });

  it("rewrites every path to the Lambda function URL", async () => {
    const a = await run();
    const rewrites = a.plan.vercelJson.rewrites as { source: string; destination: string }[];
    expect(rewrites).toHaveLength(7); // six paths, plus the root path's own rule
    expect(rewrites.at(-2)).toEqual({ source: "/", destination: rewrites.at(-1)!.destination.replace(/:path\*$/, "") });
    for (const r of rewrites) expect(r.destination, r.source).toMatch(/^https:\/\/[a-z0-9]{32}\.lambda-url\.us-east-1\.on\.aws\//);
  });

  it("turns the headers policy into one catch-all headers entry, not three copies", async () => {
    const a = await run();
    const entries = a.plan.vercelJson.headers as { source: string; headers: { key: string }[] }[];
    expect(entries.map((e) => e.source)).toEqual(["/api/:path*", "/", "/:path*"]);
    expect(entries[1].headers).toEqual(entries[2].headers);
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

  it("lists a risk shared by every path once, with the paths it covers", async () => {
    const a = await run();
    const open = a.plan.risks.filter((r) => /must accept traffic from the public internet/.test(r));
    expect(open).toHaveLength(1);
    expect(open[0].startsWith("[/_next/static/*, /img/*, /api/*, /product/*, /category/*, *] ")).toBe(true);
    expect(a.plan.risks.some((r) => r.startsWith("[*] ") && /"nw-viewer-request" runs unchanged/.test(r))).toBe(true);
  });

  it("goes to a person on the default path when its function code was not read, as in a pasted config", async () => {
    const pasted = await assess({ ...assessInputFor(NORTHWIND), resolvedFunctions: undefined });
    expect(pasted.plan.counts).toEqual({ moves: 0, proxied: 5, stays: 0, decide: 1 });
    expect(pasted.rows.find((r) => r.id === "default")?.ruleDefault).toBe("decide");
    expect(pasted.plan.middleware).toBeUndefined();
  });

  it("has an answer key for exactly its rows, and constraints that each change the rows they name", async () => {
    const a = await run();
    expect(Object.keys(key.rows).sort()).toEqual(a.rows.map((r) => r.id).sort());
    expect(key.curveballs.map((c) => c.preset)).toEqual(["no-public-origin", "keep-edge-logic-in-aws"]);
  });
});

describe("the Northwind fixture and the standing constraints", () => {
  it("names no employer product and carries no real account, secret or host", () => {
    const text = JSON.stringify([NORTHWIND, key]);
    expect(text).not.toMatch(/akamai|edgeworker|edge worker|linode/i);
    expect(text).not.toMatch(/AKIA[0-9A-Z]{16}|-----BEGIN/);
    const hosts = [...JSON.stringify(NORTHWIND.config).matchAll(/"DomainName":"([^"]+)"/g)].map((m) => m[1]);
    // One made-up Lambda function URL id; the real one is not in the repository.
    expect(hosts).toEqual(["abcd1234efgh5678abcd1234efgh5678.lambda-url.us-east-1.on.aws"]);
  });
});
