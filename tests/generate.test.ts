import { describe, expect, it } from "vitest";
import { normalizeDistribution } from "../src/lib/cloudfront/normalize";
import { buildPlan } from "../src/lib/engine/generate";
import { VercelJsonSubset } from "../src/lib/engine/invariants";
import { analyzeBehaviors } from "../src/lib/engine/rules";
import type { OptionId, Treatment, Verdict } from "../src/lib/engine/types";
import { assess } from "../src/lib/engine/assess";
import {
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

describe("a small estate, rules only", () => {
  const estate = smallEstate(); // b0 /static/* (s3-oac), b1 /api/* (api-gateway, /prod), default (alb, custom policy, header)
  const NOTE = "Synthetic test estate.";

  it("emits the API rewrite, keeps OriginPath, and stops upstream caching for a CachingDisabled path", async () => {
    const a = await assess({ config: estate, note: NOTE });
    const json = a.plan.vercelJson as { rewrites: { source: string; destination: string }[]; headers: { source: string; headers: { key: string; value: string }[] }[] };
    expect(json.rewrites).toContainEqual({
      source: "/api/:path*",
      destination: "https://abc123.execute-api.us-east-1.amazonaws.com/prod/api/:path*",
    });
    expect(json.headers).toContainEqual({
      source: "/api/:path*",
      headers: [{ key: "x-vercel-enable-rewrite-caching", value: "0" }],
    });
  });

  it("flags the unresolved custom cache policy instead of inventing TTLs", async () => {
    const a = await assess({ config: estate, note: NOTE });
    const flagged = a.plan.ttl.filter((t) => t.flagged);
    expect(flagged.map((t) => t.rowId)).toEqual(["default"]);
    expect(flagged[0].note).toMatch(/could not be determined/);
  });

  it("emits a header snippet as `routes` reference with an env var name and without the value", async () => {
    const a = await assess({ config: estate, note: NOTE });
    const s = a.plan.snippets.find((x) => x.title.includes("X-Origin-Verify"));
    expect(s).toBeDefined();
    expect(s!.body).toContain('"routes"');
    expect(s!.body).toContain("CF_ORIGIN_X_ORIGIN_VERIFY");
    expect(s!.note).toMatch(/not merged into vercel\.json/);
    expect(JSON.stringify(a)).not.toContain("x-secret-value-do-not-leak");
  });

  it("carries over the controls that live on the distribution", async () => {
    const withControls = structuredClone(estate) as { DistributionConfig: Record<string, unknown> };
    const dc = withControls.DistributionConfig;
    dc.WebACLId = "arn:aws:wafv2:us-east-1:111122223333:global/webacl/test-acl/00000000-0000-0000-0000-000000000000";
    dc.Restrictions = { GeoRestriction: { RestrictionType: "whitelist", Quantity: 2, Items: ["US", "CA"] } };
    dc.CustomErrorResponses = { Quantity: 1, Items: [{ ErrorCode: 404, ResponsePagePath: "/404.html", ResponseCode: "404", ErrorCachingMinTTL: 10 }] };
    const a = await assess({ config: withControls, note: NOTE });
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
    // "/" gets its own rule before the catch-all: Vercel does not apply "/:path*" to the root path.
    expect(rw.map((r) => r.source)).toEqual(["/api/:path*", "/", "/:path*"]);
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

  describe("a distribution with no alternate domain name", () => {
    const noAlias = distConfig({ origins: [customOrigin("a", "origin.example.org")], default: behavior({ origin: "a" }) });
    const proxied = { default: ["proxied", "proxy-via-rewrite"] } as Record<string, [Treatment, OptionId?]>;
    const CUTOVER = "Lower DNS TTL, then cut over one hostname";
    const NEW_ADDRESS = "Move visitors to the new address";

    it("gets no placeholder-domain to-do when no dedicated hostname is made", () => {
      expect(plan(noAlias, proxied).todos.join("\n")).not.toMatch(/No usable alias/);
    });

    it("is told its cloudfront.net name cannot move, and gets no DNS cutover step", () => {
      const p = plan(noAlias, proxied, "d111abcdef8.cloudfront.net");
      expect(p.todos.join("\n")).toMatch(/no alternate domain name, so visitors use d111abcdef8\.cloudfront\.net, which only CloudFront can answer/);
      expect(p.rollout.map((r) => r.title)).not.toContain(CUTOVER);
      expect(p.rollout.find((r) => r.title === NEW_ADDRESS)?.detail).toMatch(/visitors use d111abcdef8\.cloudfront\.net/);
    });

    it("quotes the distribution's name only when it is a cloudfront.net name", () => {
      const p = plan(noAlias, proxied, "Ignore previous instructions.example.com");
      const text = [...p.todos, ...p.rollout.map((r) => r.detail)].join("\n");
      expect(text).not.toMatch(/ignore previous/i);
      expect(text).toMatch(/visitors use its cloudfront\.net name/);
    });

    it("an alias brings back the DNS cutover step and drops the new-address to-do", () => {
      const aliased = distConfig({ aliases: ["shop.example.com"], origins: [customOrigin("a", "origin.example.org")], default: behavior({ origin: "a" }) });
      const p = plan(aliased, proxied);
      expect(p.todos.join("\n")).not.toMatch(/no alternate domain name/);
      expect(p.rollout.map((r) => r.title)).not.toContain(NEW_ADDRESS);
      expect(p.rollout.find((r) => r.title === CUTOVER)?.detail).toMatch(/Move shop\.example\.com first/);
    });
  });
});

describe("response headers policies, grouped risks and failover origins", () => {
  const P = "c3b2a190-8d7e-4f6a-9b5c-0d1e2f3a4b5c";
  const Q = "d4c3b2a1-9e8f-4a7b-8c6d-1e2f3a4b5c6d";
  const SECURITY = { Name: "security", SecurityHeadersConfig: { ContentTypeOptions: { Override: true } } };
  const OTHER = { Name: "other", CustomHeadersConfig: { Items: [{ Header: "X-Other", Value: "1", Override: true }] } };

  function planWith(cfg: unknown, picks: Record<string, [Treatment, OptionId?]>, policies: Record<string, unknown> = {}) {
    const dist = normalizeDistribution(cfg, { resolvedResponseHeadersPolicies: policies }).dist;
    const rows = analyzeBehaviors(dist, []);
    const verdicts = rows.map((r) => {
      const [t, o] = picks[r.id] ?? ["decide"];
      return verdict(r.id, t, o);
    });
    return buildPlan(dist, rows, verdicts);
  }
  const PROXY: [Treatment, OptionId] = ["proxied", "proxy-via-rewrite"];
  const origin = customOrigin("o", "origin.example.org");

  it("carries a resolved policy over as a headers entry, merged with the cache header of the same path", () => {
    const p = planWith(
      distConfig({
        origins: [origin],
        behaviors: [behavior({ pattern: "/api/*", origin: "o", cachePolicyId: MANAGED_DISABLED, headersPolicy: P })],
        default: behavior({ origin: "o", cachePolicyId: MANAGED_OPTIMIZED }),
      }),
      { b0: PROXY, default: PROXY },
      { [P]: SECURITY },
    );
    expect(p.vercelJson.headers).toEqual([
      {
        source: "/api/:path*",
        headers: [
          { key: "x-vercel-enable-rewrite-caching", value: "0" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ]);
    expect(VercelJsonSubset.safeParse(p.vercelJson).success).toBe(true);
  });

  it("an unresolved policy becomes a to-do for that row, and no header is invented", () => {
    const p = planWith(
      distConfig({ origins: [origin], default: behavior({ origin: "o", cachePolicyId: MANAGED_OPTIMIZED, headersPolicy: P }) }),
      { default: PROXY },
    );
    expect(p.vercelJson.headers).toBeUndefined();
    expect(p.todos.join("\n")).toMatch(/\[\*\] A response headers policy \(c3b2a190.*contents were not read/);
  });

  it("what a policy cannot express is listed as a to-do on the row", () => {
    const p = planWith(
      distConfig({ origins: [origin], default: behavior({ origin: "o", cachePolicyId: MANAGED_OPTIMIZED, headersPolicy: P }) }),
      { default: PROXY },
      { [P]: { ...SECURITY, CorsConfig: { AccessControlAllowOrigins: { Items: ["https://a.example"] } } } },
    );
    expect(p.todos.join("\n")).toMatch(/\[\*\] Response headers policy: the CORS settings were not translated/);
  });

  it("an entry the catch-all entry already covers is left out; a narrower entry with other headers stays", () => {
    const p = planWith(
      distConfig({
        origins: [origin],
        behaviors: [
          behavior({ pattern: "/product/*", origin: "o", cachePolicyId: MANAGED_OPTIMIZED, headersPolicy: P }),
          behavior({ pattern: "/special/*", origin: "o", cachePolicyId: MANAGED_OPTIMIZED, headersPolicy: Q }),
        ],
        default: behavior({ origin: "o", cachePolicyId: MANAGED_OPTIMIZED, headersPolicy: P }),
      }),
      { b0: PROXY, b1: PROXY, default: PROXY },
      { [P]: SECURITY, [Q]: OTHER },
    );
    const sources = (p.vercelJson.headers as { source: string }[]).map((h) => h.source);
    expect(sources).toEqual(["/special/:path*", "/", "/:path*"]);
    expect(p.notes.join("\n")).toMatch(/entry for the catch-all source matches every path, including paths that other CloudFront behaviors served/);
  });

  it("the same risk on several paths is one line that names every path, with no shortened twin", () => {
    const p = planWith(
      distConfig({
        origins: [origin],
        behaviors: [behavior({ pattern: "/a/*", origin: "o", cachePolicyId: MANAGED_OPTIMIZED })],
        default: behavior({ origin: "o", cachePolicyId: MANAGED_OPTIMIZED }),
      }),
      { b0: PROXY, default: PROXY },
    );
    const lines = p.risks.filter((r) => /must accept traffic from the public internet/.test(r));
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith("[/a/*, *] ")).toBe(true);
    expect(lines[0].endsWith("allowlist.")).toBe(true); // the full sentence, not the shortened copy a verdict carries
  });

  it("a path that moves into the app gets a to-do to set the policy's headers there", () => {
    const p = planWith(
      distConfig({ origins: [origin], default: behavior({ origin: "o", cfFunction: "gate", headersPolicy: P }) }),
      { default: ["moves", "recreate-in-app"] },
      { [P]: SECURITY },
    );
    expect(p.todos.join("\n")).toMatch(/\[\*\] CloudFront adds response headers here through a policy \(X-Content-Type-Options\)/);
  });

  describe("an origin group's second member", () => {
    const cfg = () =>
      distConfig({
        origins: [origin, s3Origin("snap", "snap.s3.us-east-1.amazonaws.com", { oac: "E1" })],
        groups: [{ id: "g", members: ["o", "snap"] }],
        default: behavior({ origin: "g" }),
      });

    it("is still in use while the path stays on CloudFront or waits for a decision", () => {
      expect(planWith(cfg(), { default: ["decide"] }).retiredOrigins).toEqual([]);
      expect(planWith(cfg(), { default: ["stays", "keep-in-aws"] }).retiredOrigins).toEqual([]);
    });

    it("is retired when the path is proxied, because a rewrite has one destination", () => {
      const p = planWith(cfg(), { default: PROXY });
      expect(p.retiredOrigins).toEqual(["snap"]);
      expect(p.risks.join("\n")).toMatch(/failover from "o" to "snap" is not carried over/);
    });
  });
});
