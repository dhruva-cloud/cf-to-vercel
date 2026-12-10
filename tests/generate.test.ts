import { describe, expect, it } from "vitest";
import { normalizeDistribution } from "../src/lib/cloudfront/normalize";
import { buildPlan } from "../src/lib/engine/generate";
import { VercelJsonSubset } from "../src/lib/engine/invariants";
import { analyzeBehaviors } from "../src/lib/engine/rules";
import type { OptionId, Treatment, Verdict } from "../src/lib/engine/types";
import { getScenario } from "../src/lib/scenarios";
import { assess } from "../src/lib/engine/assess";
import {
  CUSTOM_POLICY,
  MANAGED_DISABLED,
  MANAGED_OPTIMIZED,
  behavior,
  customOrigin,
  distConfig,
  s3Origin,
  smallEstate,
} from "./helpers";

const verdict = (rowId: string, treatment: Treatment, option?: OptionId): Verdict => ({
  rowId,
  treatment,
  option,
  rationale: "test",
  capabilityIds: ["aws.migration-guide"],
  risks: [],
  source: "human",
  because: [],
});

/** Build a plan from a config and a verdict per row id. */
function plan(cfg: unknown, picks: Record<string, [Treatment, OptionId?]>, domainName?: string) {
  const dist = { ...normalizeDistribution(cfg).dist, domainName };
  const rows = analyzeBehaviors(dist, []);
  const verdicts = rows.map((r) => {
    const [t, o] = picks[r.id] ?? ["decide"];
    return verdict(r.id, t, o);
  });
  return buildPlan(dist, rows, verdicts);
}

describe("acme-retail, rules only", () => {
  const acme = getScenario("acme-retail")!;
  it("emits the API rewrite, keeps OriginPath, and stops upstream caching for a CachingDisabled path", async () => {
    const a = await assess({ config: acme.config, note: acme.note });
    const json = a.plan.vercelJson as { rewrites: { source: string; destination: string }[]; headers: { source: string; headers: { key: string; value: string }[] }[] };
    expect(json.rewrites).toContainEqual({
      source: "/api/:path*",
      destination: "https://a1b2c3d4e5.execute-api.us-east-1.amazonaws.com/prod/api/:path*",
    });
    expect(json.headers).toContainEqual({
      source: "/api/:path*",
      headers: [{ key: "x-vercel-enable-rewrite-caching", value: "0" }],
    });
  });

  it("flags the unresolved custom cache policy instead of inventing TTLs", async () => {
    const a = await assess({ config: acme.config, note: acme.note });
    const flagged = a.plan.ttl.filter((t) => t.flagged);
    expect(flagged.map((t) => t.rowId)).toEqual(["default"]);
    expect(flagged[0].note).toMatch(/could not be determined/);
  });

  it("emits a header snippet as `routes` reference with an env var name and without the value", async () => {
    const a = await assess({ config: acme.config, note: acme.note });
    const s = a.plan.snippets.find((x) => x.title.includes("X-Origin-Verify"));
    expect(s).toBeDefined();
    expect(s!.body).toContain('"routes"');
    expect(s!.body).toContain("CF_ORIGIN_X_ORIGIN_VERIFY");
    expect(s!.note).toMatch(/not merged into vercel\.json/);
    expect(JSON.stringify(a)).not.toContain("demo-value-not-a-real-secret");
  });

  it("carries over the controls that live on the distribution", async () => {
    const a = await assess({ config: acme.config, note: acme.note });
    expect(a.plan.controls.map((c) => c.id).sort()).toEqual(["aliases", "errors", "geo", "waf"]);
    expect(a.plan.firewall.map((f) => f.id)).toEqual(expect.arrayContaining(["port-waf", "geo-restriction"]));
    expect(a.plan.todos.join("\n")).toMatch(/Custom error response 404/);
  });
});

describe("treatments", () => {
  const cfg = smallEstate(); // b0 /static/* (s3-oac), b1 /api/* (api-gateway, /prod), default (alb, custom policy, header)

  it("stays + dedicated-hostname: a non-permanent redirect, a hostname, and DNS/cert todos", () => {
    const p = plan(cfg, { b0: ["stays", "dedicated-hostname"], b1: ["proxied", "proxy-via-rewrite"], default: ["proxied", "proxy-via-rewrite"] });
    expect(p.vercelJson.redirects).toEqual([{ source: "/static/:path*", destination: "https://static.shop.example.com/static/:path*", permanent: false }]);
    expect(p.stays[0]).toMatchObject({ pattern: "/static/*", hostname: "static.shop.example.com" });
    expect(p.todos.join("\n")).toMatch(/Create static\.shop\.example\.com .*ACM certificate in us-east-1/);
  });

  it("stays on the catch-all can't be a redirect: it becomes a todo about the hostname split", () => {
    const p = plan(cfg, { default: ["stays", "keep-in-aws"], b0: ["decide"], b1: ["decide"] });
    expect(p.vercelJson.redirects).toBeUndefined();
    expect(p.todos.join("\n")).toMatch(/default traffic stays on CloudFront/);
  });

  it("proxied rows produce rewrites in precedence order with the catch-all last", () => {
    const p = plan(cfg, { b1: ["proxied", "proxy-via-rewrite"], default: ["proxied", "proxy-via-rewrite"] });
    const rw = p.vercelJson.rewrites as { source: string }[];
    expect(rw.map((r) => r.source)).toEqual(["/api/:path*", "/:path*"]);
  });

  it("via-cloudfront-host rewrites to the distribution's own domain, or to a loud placeholder", () => {
    const withDomain = plan(cfg, { b0: ["proxied", "via-cloudfront-host"] }, "d111abcdef.cloudfront.net");
    expect(withDomain.vercelJson.rewrites).toEqual([{ source: "/static/:path*", destination: "https://d111abcdef.cloudfront.net/static/:path*" }]);
    const without = plan(cfg, { b0: ["proxied", "via-cloudfront-host"] });
    expect(JSON.stringify(without.vercelJson)).toContain("replace-with-distribution-id.cloudfront.net");
    expect(without.todos.join("\n")).toMatch(/Replace replace-with-distribution-id/);
  });

  it("an untranslatable pattern becomes a todo, never a guessed rewrite", () => {
    const odd = distConfig({
      origins: [customOrigin("a", "origin.example.org")],
      behaviors: [behavior({ pattern: "*.jpg", origin: "a" })],
      default: behavior({ origin: "a" }),
    });
    const p = plan(odd, { b0: ["proxied", "proxy-via-rewrite"], default: ["decide"] });
    expect(p.vercelJson.rewrites).toBeUndefined();
    expect(p.todos.join("\n")).toMatch(/\[\*\.jpg\] CloudFront pattern cannot be translated/);
  });

  it("an unsafe origin domain is refused with a todo", () => {
    const evil = distConfig({
      origins: [customOrigin("a", "origin.example.org/../x?y=1")],
      default: behavior({ origin: "a" }),
    });
    const p = plan(evil, { default: ["proxied", "proxy-via-rewrite"] });
    expect(p.vercelJson.rewrites).toBeUndefined();
    expect(p.todos.join("\n")).toMatch(/looks unusual/);
  });

  it("moves + recreate-as-firewall-rule yields a Log-first firewall spec", () => {
    const gated = distConfig({
      origins: [customOrigin("a", "x-1.us-east-1.elb.amazonaws.com")],
      behaviors: [behavior({ pattern: "/admin/*", origin: "a", cfFunction: "office-only" })],
      default: behavior({ origin: "a" }),
    });
    const p = plan(gated, { b0: ["moves", "recreate-as-firewall-rule"], default: ["proxied", "proxy-via-rewrite"] });
    const f = p.firewall.find((x) => x.id === "recreate-b0")!;
    expect(f.conditions[0]).toBe("Request path starts with /admin");
    expect(f.rollout[0]).toMatch(/Log/);
    expect(f.notes.join(" ")).toMatch(/not in the CloudFront config/);
  });

  it("origins nobody uses any more are listed as retired; origins still referenced are not", () => {
    const p = plan(cfg, { b0: ["moves", "move-to-repo-or-blob"], b1: ["decide"], default: ["proxied", "proxy-via-rewrite"] });
    expect(p.retiredOrigins).toEqual(["assets"]);
  });

  it("expose-with-secret-header adds a new-secret snippet using the header name only", () => {
    const p = plan(cfg, { default: ["proxied", "expose-with-secret-header"] });
    expect(p.snippets.some((s) => s.title.startsWith("Shared-secret header") && s.body.includes("CF_ORIGIN_X_ORIGIN_SECRET"))).toBe(true);
  });

  it("forced TTLs override upstream headers; open TTLs only add a note", () => {
    const forced = distConfig({
      origins: [customOrigin("a", "origin.example.org")],
      behaviors: [behavior({ pattern: "/f/*", origin: "a", legacyTtl: { min: 300, def: 300, max: 300 } })],
      default: behavior({ origin: "a", cachePolicyId: MANAGED_OPTIMIZED }),
    });
    const p = plan(forced, { b0: ["proxied", "proxy-via-rewrite"], default: ["proxied", "proxy-via-rewrite"] });
    expect(p.vercelJson.headers).toEqual([{ source: "/f/:path*", headers: [{ key: "CDN-Cache-Control", value: "max-age=300" }] }]);
    expect(p.ttl.find((t) => t.rowId === "default")!.note).toMatch(/honors the origin's Cache-Control/);
    const disabled = plan(smallEstate(), { b1: ["proxied", "proxy-via-rewrite"] });
    expect(MANAGED_DISABLED).toBeTruthy();
    expect(JSON.stringify(disabled.vercelJson.headers)).toContain("x-vercel-enable-rewrite-caching");
  });

  it("proxied rows always have a TTL entry, and the region hint is scoped to Functions", () => {
    const p = plan(cfg, { b1: ["proxied", "proxy-via-rewrite"], default: ["proxied", "proxy-via-rewrite"] });
    expect(p.ttl.map((t) => t.rowId).sort()).toEqual(["b1", "default"]);
    const hint = p.notes.find((n) => n.includes('"regions"'));
    expect(hint).toMatch(/applies to Functions, not to CDN rewrites/);
    expect(hint).toContain("iad1");
  });

  it("counts every treatment", () => {
    const p = plan(cfg, { b0: ["moves"], b1: ["proxied", "proxy-via-rewrite"], default: ["decide"] });
    expect(p.counts).toEqual({ moves: 1, proxied: 1, stays: 0, decide: 1 });
  });

  it("is deterministic and always inside the verified vercel.json subset", () => {
    const picks: Record<string, [Treatment, OptionId?]> = { b0: ["stays", "dedicated-hostname"], b1: ["proxied", "proxy-via-rewrite"], default: ["proxied", "proxy-via-rewrite"] };
    const a = plan(cfg, picks);
    const b = plan(cfg, picks);
    expect(a.vercelJsonText).toBe(b.vercelJsonText);
    expect(VercelJsonSubset.safeParse(a.vercelJson).success).toBe(true);
  });

  it("never emits `routes`, `functions` or other unverified top-level keys into vercel.json", () => {
    const p = plan(cfg, { default: ["proxied", "expose-with-secret-header"], b1: ["proxied", "proxy-via-rewrite"], b0: ["stays", "dedicated-hostname"] });
    expect(Object.keys(p.vercelJson).filter((k) => !["$schema", "rewrites", "redirects", "headers"].includes(k))).toEqual([]);
  });

  it("origin without an alias gets a placeholder domain and says so", () => {
    const noAlias = distConfig({
      origins: [s3Origin("a", "b.s3.us-east-1.amazonaws.com", { oac: "E1" })],
      default: behavior({ origin: "a" }),
    });
    const p = plan(noAlias, { default: ["stays", "dedicated-hostname"] });
    expect(p.todos.join("\n")).toMatch(/No usable alias/);
  });
});
