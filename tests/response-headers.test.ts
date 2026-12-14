import { describe, expect, it } from "vitest";
import { MAX_POLICY_HEADERS, flattenResponseHeadersPolicy } from "../src/lib/cloudfront/response-headers";

const policy = (over: Record<string, unknown> = {}) => ({
  Name: "storefront-headers",
  SecurityHeadersConfig: {
    ContentTypeOptions: { Override: true },
    ReferrerPolicy: { Override: true, ReferrerPolicy: "strict-origin-when-cross-origin" },
    StrictTransportSecurity: { Override: true, AccessControlMaxAgeSec: 31536000, IncludeSubdomains: true, Preload: false },
  },
  CustomHeadersConfig: {
    Quantity: 1,
    Items: [{ Header: "Permissions-Policy", Value: "camera=(), microphone=()", Override: true }],
  },
  ...over,
});

describe("flattenResponseHeadersPolicy", () => {
  it("turns security and custom headers into key/value pairs, security headers first", () => {
    const flat = flattenResponseHeadersPolicy(policy());
    expect(flat.name).toBe("storefront-headers");
    expect(flat.headers).toEqual([
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
      { key: "Permissions-Policy", value: "camera=(), microphone=()" },
    ]);
    expect(flat.untranslated).toEqual([]);
  });

  it("builds Strict-Transport-Security from its parts, preload included", () => {
    const flat = flattenResponseHeadersPolicy({
      SecurityHeadersConfig: {
        StrictTransportSecurity: { Override: true, AccessControlMaxAgeSec: 600, IncludeSubdomains: false, Preload: true },
      },
    });
    expect(flat.headers).toEqual([{ key: "Strict-Transport-Security", value: "max-age=600; preload" }]);
  });

  it("reads the enforcing CSP and frame options", () => {
    const flat = flattenResponseHeadersPolicy({
      SecurityHeadersConfig: {
        ContentSecurityPolicy: { Override: true, ContentSecurityPolicy: "default-src 'self'" },
        FrameOptions: { Override: true, FrameOption: "DENY" },
      },
    });
    expect(flat.headers.map((h) => h.key)).toEqual(["Content-Security-Policy", "X-Frame-Options"]);
  });

  it("drops a header whose name or value is not plain, and says so instead of repairing it", () => {
    const flat = flattenResponseHeadersPolicy({
      CustomHeadersConfig: {
        Items: [
          { Header: "X-Ok", Value: "fine", Override: true },
          { Header: "Bad Name", Value: "x", Override: true },
          { Header: "X-Newline", Value: "a\r\nSet-Cookie: x=1", Override: true },
          { Header: "X-Unicode", Value: "café", Override: true },
          { Header: "X-Empty", Value: "   ", Override: true },
          { Header: "X-Long", Value: "a".repeat(1025), Override: true },
        ],
      },
    });
    expect(flat.headers).toEqual([{ key: "X-Ok", value: "fine" }]);
    expect(flat.untranslated).toHaveLength(5);
    expect(flat.untranslated.join("\n")).toMatch(/Bad Name/);
    expect(flat.untranslated.join("\n")).toMatch(/X-Newline was skipped/);
  });

  it("keeps the first of two headers with the same name, whatever the case", () => {
    const flat = flattenResponseHeadersPolicy({
      SecurityHeadersConfig: { ReferrerPolicy: { Override: true, ReferrerPolicy: "no-referrer" } },
      CustomHeadersConfig: { Items: [{ Header: "referrer-policy", Value: "origin", Override: true }] },
    });
    expect(flat.headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
    expect(flat.untranslated.join(" ")).toMatch(/more than once/);
  });

  it("reports what it does not translate: CORS, removed headers, Server-Timing, X-XSS-Protection", () => {
    const flat = flattenResponseHeadersPolicy({
      SecurityHeadersConfig: { XSSProtection: { Override: true, Protection: true, ModeBlock: true } },
      CorsConfig: { AccessControlAllowOrigins: { Items: ["https://a.example"] } },
      RemoveHeadersConfig: { Items: [{ Header: "Server" }, { Header: "X-Powered-By" }] },
      ServerTimingHeadersConfig: { Enabled: true, SamplingRate: 5 },
    });
    expect(flat.headers).toEqual([]);
    const text = flat.untranslated.join("\n");
    expect(text).toMatch(/X-XSS-Protection/);
    expect(text).toMatch(/CORS/);
    expect(text).toMatch(/removal of Server, X-Powered-By/);
    expect(text).toMatch(/Server-Timing/);
  });

  it("says which headers CloudFront sets only when the origin sent none", () => {
    const flat = flattenResponseHeadersPolicy({
      CustomHeadersConfig: { Items: [{ Header: "X-Fallback", Value: "1", Override: false }] },
    });
    expect(flat.headers).toEqual([{ key: "X-Fallback", value: "1" }]);
    expect(flat.untranslated.join(" ")).toMatch(/X-Fallback is set only when the origin sends none/);
  });

  it("caps the number of headers", () => {
    const many = Array.from({ length: MAX_POLICY_HEADERS + 5 }, (_, i) => ({ Header: `X-H${i}`, Value: "1", Override: true }));
    const flat = flattenResponseHeadersPolicy({ CustomHeadersConfig: { Items: many } });
    expect(flat.headers).toHaveLength(MAX_POLICY_HEADERS);
    expect(flat.untranslated.join(" ")).toMatch(/more than 40 headers/);
  });

  it("copes with anything that is not a policy object", () => {
    for (const bad of [null, undefined, 42, "x", [], { SecurityHeadersConfig: "nope", CustomHeadersConfig: 3 }]) {
      expect(flattenResponseHeadersPolicy(bad)).toEqual({ name: undefined, headers: [], untranslated: [] });
    }
  });
});
