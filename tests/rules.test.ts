import { describe, expect, it } from "vitest";
import { normalizeDistribution } from "../src/lib/cloudfront/normalize";
import { analyzeBehaviors, defaultOptionFor, OPTIONS } from "../src/lib/engine/rules";
import { OPTION_IDS } from "../src/lib/engine/types";
import { CAPABILITY_IDS } from "../src/lib/vercel/capabilities";
import {
  MANAGED_OPTIMIZED,
  behavior,
  customOrigin,
  distConfig,
  s3Origin,
  smallEstate,
  vpcOrigin,
} from "./helpers";
import type { PresetId } from "../src/lib/engine/types";

const rowsFor = (cfg: unknown, constraints: PresetId[] = []) =>
  analyzeBehaviors(normalizeDistribution(cfg).dist, constraints);

/** One-behavior distribution around a given origin and behavior options. */
const single = (origin: unknown, b: Parameters<typeof behavior>[0], constraints: PresetId[] = []) =>
  rowsFor(distConfig({ origins: [origin], default: behavior(b) }), constraints)[0];

describe("rules per origin kind", () => {
  it("S3 with OAC: only moves/decide are allowed, default is decide (never proxied, never silently left behind)", () => {
    const r = single(s3Origin("a", "b.s3.us-east-1.amazonaws.com", { oac: "E1" }), { origin: "a" });
    expect(r.allowed).toEqual(["decide", "moves"]);
    expect(r.ruleDefault).toBe("decide");
    expect(r.suggestedOption).toBe("dedicated-hostname");
    expect(r.options.map((o) => o.id)).toEqual(["dedicated-hostname", "via-cloudfront-host", "move-to-repo-or-blob"]);
    expect(r.capabilityIds).toContain("aws.oac-only-own-distribution");
  });

  it("S3 website endpoint: no direct-rewrite option because the endpoint is HTTP only", () => {
    const r = single(customOrigin("a", "b.s3-website-us-east-1.amazonaws.com", { protocol: "http-only" }), { origin: "a" });
    expect(r.allowed).toEqual(["decide", "moves"]);
    expect(r.options.map((o) => o.id)).not.toContain("direct-rewrite");
    expect(r.flags).toContain("http-only-origin");
  });

  it("public S3: proxied by default via a direct rewrite", () => {
    const r = single(s3Origin("a", "b.s3.us-east-1.amazonaws.com"), { origin: "a" });
    expect(r.ruleDefault).toBe("proxied");
    expect(r.suggestedOption).toBe("direct-rewrite");
  });

  it("ALB, API Gateway, Lambda URL and custom origins: proxied by default", () => {
    for (const domain of [
      "x-1.us-east-1.elb.amazonaws.com",
      "a.execute-api.us-east-1.amazonaws.com",
      "abcdefghijklmnopqrstuvwxyz123456.lambda-url.us-east-1.on.aws",
      "origin.example.org",
    ]) {
      const r = single(customOrigin("a", domain), { origin: "a" });
      expect(r.ruleDefault, domain).toBe("proxied");
      expect(r.allowed, domain).toEqual(["decide", "proxied", "moves"]);
    }
  });

  it("VPC origin: cannot be proxied or moved automatically", () => {
    const r = single(vpcOrigin("v"), { origin: "v" });
    expect(r.allowed).toEqual(["decide", "stays"]);
    expect(r.ruleDefault).toBe("decide");
    expect(r.options.map((o) => o.id)).toContain("private-connectivity");
    expect(r.capabilityIds).toContain("private.dynamic-ips");
  });

  it("an edge function overrides everything: decide/stays only, and the code is declared unseen", () => {
    const r = single(customOrigin("a", "x-1.us-east-1.elb.amazonaws.com"), { origin: "a", cfFunction: "gate" });
    expect(r.allowed).toEqual(["decide", "stays"]);
    expect(r.ruleDefault).toBe("decide");
    expect(r.options.map((o) => o.id)).toContain("recreate-as-firewall-rule");
    expect(r.facts.join(" ")).toMatch(/code is not in the config/);
  });

  it("Lambda@Edge can never be recreated as a firewall rule", () => {
    const r = single(customOrigin("a", "x-1.us-east-1.elb.amazonaws.com"), { origin: "a", lambdaEdge: "resize" });
    expect(r.options.map((o) => o.id)).not.toContain("recreate-as-firewall-rule");
    expect(r.risks.join(" ")).toMatch(/Lambda@Edge/);
  });

  it("signed content: never proxied", () => {
    const r = single(s3Origin("a", "b.s3.us-east-1.amazonaws.com", { oac: "E1" }), { origin: "a", signed: true });
    expect(r.allowed).toEqual(["decide", "stays"]);
    expect(r.suggestedOption).toBe("keep-in-aws");
  });

  it("flags unknown TTLs, untranslatable patterns, http-only origins and required origin headers", () => {
    const rows = rowsFor(
      distConfig({
        origins: [customOrigin("a", "origin.example.org", { protocol: "http-only", headers: ["X-Origin-Verify"] })],
        behaviors: [behavior({ pattern: "*.jpg", origin: "a", cachePolicyId: MANAGED_OPTIMIZED })],
        default: behavior({ origin: "a" }),
      }),
    );
    expect(rows[0].flags).toEqual(expect.arrayContaining(["untranslatable-pattern", "http-only-origin", "origin-header-required"]));
    expect(rows[1].flags).toContain("unknown-ttl");
    expect(rows[1].risks.join(" ")).toMatch(/X-Origin-Verify/);
  });

  it("write methods are called out as a fact", () => {
    const r = single(customOrigin("a", "origin.example.org"), { origin: "a", methods: ["GET", "HEAD", "POST"] });
    expect(r.facts.join(" ")).toMatch(/write methods: POST/);
  });
});

describe("row invariants that hold for every kind of row", () => {
  const rows = rowsFor(smallEstate());
  it("decide is always allowed, the default is allowed, and every option exists with its own treatment", () => {
    for (const r of rows) {
      expect(r.allowed).toContain("decide");
      expect(r.allowed).toContain(r.ruleDefault);
      for (const o of r.options) expect(o).toEqual(OPTIONS[o.id]);
      if (r.suggestedOption) expect(r.options.map((o) => o.id)).toContain(r.suggestedOption);
      expect(r.capabilityIds.length).toBeGreaterThan(0);
      for (const c of r.capabilityIds) expect(CAPABILITY_IDS.has(c), c).toBe(true);
    }
  });

  it("every option id in the catalog is known to the schema", () => {
    expect(Object.keys(OPTIONS).sort()).toEqual([...OPTION_IDS].sort());
  });

  it("defaultOptionFor picks the suggested option when its treatment matches, else the first one that matches", () => {
    const r = rows.find((x) => x.originKind === "s3-oac")!;
    expect(defaultOptionFor(r, "stays")).toBe("dedicated-hostname");
    expect(defaultOptionFor(r, "moves")).toBe("move-to-repo-or-blob");
    expect(defaultOptionFor(r, "proxied")).toBe("via-cloudfront-host");
  });
});

describe("constraints", () => {
  const cfg = smallEstate();

  it("keep-s3-content-in-aws locks S3 rows to stays and leaves others alone", () => {
    const rows = rowsFor(cfg, ["keep-s3-content-in-aws"]);
    const s3 = rows.find((r) => r.originKind === "s3-oac")!;
    expect(s3.locked).toEqual({ treatment: "stays", option: "dedicated-hostname" });
    expect(s3.allowed).toEqual(["stays"]);
    expect(s3.options.every((o) => o.treatment === "stays")).toBe(true);
    expect(s3.because).toEqual(["keep-s3-content-in-aws"]);
    expect(rows.filter((r) => r.originKind !== "s3-oac").every((r) => !r.locked && r.because.length === 0)).toBe(true);
  });

  it("keep-edge-logic-in-aws locks only rows with an edge function", () => {
    const withFn = distConfig({
      origins: [customOrigin("a", "x-1.us-east-1.elb.amazonaws.com")],
      behaviors: [behavior({ pattern: "/admin/*", origin: "a", cfFunction: "gate" })],
      default: behavior({ origin: "a" }),
    });
    const rows = rowsFor(withFn, ["keep-edge-logic-in-aws"]);
    expect(rows[0].locked).toEqual({ treatment: "stays", option: "keep-in-aws" });
    expect(rows[1].locked).toBeUndefined();
  });

  it("no-public-origin removes proxying from public endpoints and turns a proxied default into decide", () => {
    const rows = rowsFor(cfg, ["no-public-origin"]);
    const alb = rows.find((r) => r.originKind === "alb")!;
    const api = rows.find((r) => r.originKind === "api-gateway")!;
    for (const r of [alb, api]) {
      expect(r.allowed).not.toContain("proxied");
      expect(r.ruleDefault).toBe("decide");
      expect(r.options.every((o) => o.treatment !== "proxied")).toBe(true);
      expect(r.because).toEqual(["no-public-origin"]);
    }
    // S3 behind OAC is not a public endpoint: untouched.
    const s3 = rows.find((r) => r.originKind === "s3-oac")!;
    expect(s3.because).toEqual([]);
  });

  it("a change in constraints changes the hash of exactly the affected rows", () => {
    const before = rowsFor(cfg);
    const after = rowsFor(cfg, ["no-public-origin"]);
    const changed = before.filter((r, i) => r.hash !== after[i].hash).map((r) => r.originKind);
    expect(changed.sort()).toEqual(["alb", "api-gateway"]);
  });

  it("duplicate and unknown constraints do no harm", () => {
    const rows = rowsFor(cfg, ["no-public-origin", "no-public-origin"]);
    expect(rows.find((r) => r.originKind === "alb")!.because).toEqual(["no-public-origin"]);
  });

  it("a lock wins over narrowing on the same row", () => {
    const cfgLocked = distConfig({
      origins: [customOrigin("a", "x-1.us-east-1.elb.amazonaws.com")],
      default: behavior({ origin: "a", cfFunction: "gate" }),
    });
    const [r] = rowsFor(cfgLocked, ["no-public-origin", "keep-edge-logic-in-aws"]);
    expect(r.locked?.treatment).toBe("stays");
    expect(r.because).toEqual(["keep-edge-logic-in-aws"]);
  });
});

describe("origin groups, Origin Shield, signed edge functions and response headers", () => {
  const withGroup = (b: Omit<Parameters<typeof behavior>[0], "origin">, opts: { shield?: string } = {}) =>
    rowsFor(
      distConfig({
        origins: [customOrigin("app", "origin.example.org", opts), s3Origin("snap", "snap.s3.us-east-1.amazonaws.com", { oac: "E1" })],
        groups: [{ id: "g", members: ["app", "snap"] }],
        default: behavior({ ...b, origin: "g" }),
      }),
    )[0];

  it("a failover group takes away the automatic proxy default: a rewrite has one destination", () => {
    const r = withGroup({});
    expect(r.ruleDefault).toBe("decide");
    expect(r.allowed).not.toContain("proxied");
    expect(r.suggestedOption).toBe("keep-in-aws");
    expect(r.options.map((o) => o.id)).toContain("proxy-via-rewrite"); // a person may still accept losing failover
    expect(r.risks.join(" ")).toMatch(/one destination.*failover from "app" to "snap"/);
    expect(r.facts.join(" ")).toMatch(/origin group "g" \(primary "app", then "snap" on 500, 502, 503, 504\)/);
    expect(r.flags).toContain("origin-group-failover");
  });

  it("a failover group on a row that already needs a decision only adds the risk", () => {
    const r = withGroup({ cfFunction: "gate" });
    expect(r.ruleDefault).toBe("decide");
    expect(r.options.map((o) => o.id)).toEqual(["keep-in-aws", "recreate-as-firewall-rule", "recreate-in-app"]);
    expect(r.risks.join(" ")).toMatch(/one destination/);
  });

  it("Origin Shield is a fact on every row of that origin, and a risk when the row could be proxied", () => {
    const proxied = single(customOrigin("o", "origin.example.org", { shield: "eu-west-1" }), { origin: "o" });
    expect(proxied.ruleDefault).toBe("proxied");
    expect(proxied.facts.join(" ")).toMatch(/Origin Shield is on for this origin \(eu-west-1\)/);
    expect(proxied.risks.join(" ")).toMatch(/Origin Shield has no counterpart in a Vercel rewrite/);
    expect(proxied.flags).toContain("origin-shield");

    const gated = single(customOrigin("o", "origin.example.org", { shield: "eu-west-1" }), { origin: "o", cfFunction: "gate" });
    expect(gated.facts.join(" ")).toMatch(/Origin Shield/);
    expect(gated.risks.join(" ")).not.toMatch(/Origin Shield/); // no proxy option on this row, so the risk would not apply

    const none = single(customOrigin("o", "origin.example.org"), { origin: "o" });
    expect(none.facts.join(" ")).not.toMatch(/Origin Shield/);
  });

  it("a path that is both signed and behind an edge function keeps the signed warning", () => {
    const r = single(customOrigin("o", "origin.example.org"), { origin: "o", cfFunction: "gate", signed: true });
    expect(r.ruleDefault).toBe("decide");
    expect(r.risks.join(" ")).toMatch(/also requires signed URLs or cookies/);
    const plain = single(customOrigin("o", "origin.example.org"), { origin: "o", cfFunction: "gate" });
    expect(plain.risks.join(" ")).not.toMatch(/signed/);
  });

  it("states what a response headers policy contributes, or that it was not read", () => {
    const unread = single(customOrigin("o", "origin.example.org"), { origin: "o", headersPolicy: "pol-1" });
    expect(unread.facts.join(" ")).toMatch(/Response headers policy pol-1 is attached; its contents were not read/);
    expect(unread.flags).toContain("response-headers-unread");

    const dist = normalizeDistribution(
      distConfig({ origins: [customOrigin("o", "origin.example.org")], default: behavior({ origin: "o", headersPolicy: "pol-1" }) }),
      { resolvedResponseHeadersPolicies: { "pol-1": { Name: "hdrs", SecurityHeadersConfig: { ContentTypeOptions: { Override: true } } } } },
    ).dist;
    const read = analyzeBehaviors(dist, [])[0];
    expect(read.facts.join(" ")).toMatch(/Response headers policy "hdrs" adds 1 header\(s\): X-Content-Type-Options/);
    expect(read.flags).not.toContain("response-headers-unread");
  });

  it("the no-public-origin constraint removes the proxy option from a failover row too", () => {
    const rows = analyzeBehaviors(
      normalizeDistribution(
        distConfig({
          origins: [customOrigin("app", "origin.example.org"), s3Origin("snap", "snap.s3.us-east-1.amazonaws.com", { oac: "E1" })],
          groups: [{ id: "g", members: ["app", "snap"] }],
          default: behavior({ origin: "g" }),
        }),
      ).dist,
      ["no-public-origin"],
    );
    expect(rows[0].options.some((o) => o.treatment === "proxied")).toBe(false);
    expect(rows[0].because).toContain("no-public-origin");
  });
});
