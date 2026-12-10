import { describe, expect, it } from "vitest";
import { buildDestination, hashString, isSafeHost, translatePattern } from "../src/lib/engine/patterns";
import type { Origin } from "../src/lib/cloudfront/types";
import { vercelRegionFor, AWS_TO_VERCEL_REGION } from "../src/lib/vercel/regions";

const origin = (o: Partial<Origin> = {}): Origin => ({
  id: "o",
  domain: "origin.example.org",
  path: "",
  kind: "custom-http",
  customHeaderNames: [],
  ...o,
});

describe("translatePattern", () => {
  it("translates the three safe shapes", () => {
    expect(translatePattern("*")).toMatchObject({ source: "/:path*", kind: "catch-all" });
    expect(translatePattern("/*")).toMatchObject({ source: "/:path*", kind: "catch-all" });
    expect(translatePattern("/api/*")).toMatchObject({ source: "/api/:path*", kind: "prefix" });
    expect(translatePattern("/robots.txt")).toMatchObject({ source: "/robots.txt", kind: "exact" });
    expect(translatePattern("/a/b-c/*")).toMatchObject({ source: "/a/b-c/:path*" });
  });

  it.each(["*.jpg", "/img/*.png", "/a/*/b", "/a?b", "api/*", "/a//b/*", "/../etc/*", "/a b/*", "/x:y/*", "/(x)/*", ""])(
    "refuses %j instead of guessing",
    (p) => {
      expect(translatePattern(p)).toBeNull();
    },
  );
});

describe("buildDestination", () => {
  const t = translatePattern("/api/*")!;

  it("uses https by default and keeps the origin path in front", () => {
    expect(buildDestination(origin({ path: "/prod" }), t)).toBe("https://origin.example.org/prod/api/:path*");
  });

  it("uses http only for http-only origins and S3 website endpoints", () => {
    expect(buildDestination(origin({ protocolPolicy: "http-only" }), t)).toMatch(/^http:\/\//);
    expect(buildDestination(origin({ kind: "s3-website" }), t)).toMatch(/^http:\/\//);
  });

  it("returns null for unsafe hosts and origin paths", () => {
    expect(buildDestination(origin({ domain: "evil.com/path?x=1" }), t)).toBeNull();
    expect(buildDestination(origin({ domain: "localhost" }), t)).toBeNull();
    expect(buildDestination(origin({ path: "/a b" }), t)).toBeNull();
    expect(buildDestination(origin({ path: "/../x" }), t)).toBeNull();
    expect(buildDestination(origin({ path: "x" }), t)).toBeNull();
  });

  it("can send to an override host (the distribution's own cloudfront.net name)", () => {
    expect(buildDestination(origin(), t, "d111.cloudfront.net")).toBe("https://d111.cloudfront.net/api/:path*");
  });
});

describe("helpers", () => {
  it("isSafeHost", () => {
    expect(isSafeHost("a.example.com")).toBe(true);
    expect(isSafeHost("a_b.example.com")).toBe(false);
    expect(isSafeHost("example")).toBe(false);
    expect(isSafeHost("a.example.com/evil")).toBe(false);
  });

  it("hashString is stable and sensitive to changes", () => {
    expect(hashString("x")).toBe(hashString("x"));
    expect(hashString("x")).not.toBe(hashString("y"));
    expect(hashString("")).toHaveLength(14);
  });

  it("maps AWS regions to Vercel regions only when it knows the answer", () => {
    expect(vercelRegionFor("us-east-1")).toBe("iad1");
    expect(vercelRegionFor("eu-central-1")).toBe("fra1");
    expect(vercelRegionFor("mars-north-1")).toBeUndefined();
    expect(vercelRegionFor(undefined)).toBeUndefined();
    expect(Object.keys(AWS_TO_VERCEL_REGION)).toHaveLength(19);
  });
});
