import type { Origin } from "../cloudfront/types";

/**
 * CloudFront path patterns -> Vercel path-to-regexp sources.
 *
 * Only three shapes are translated automatically. Anything else (extension globs like `*.jpg`,
 * mid-path wildcards, `?` matchers) returns null and becomes a manual TODO instead of a guess.
 * Every output is checked against strict character classes so nothing from the (untrusted)
 * config can inject structure into the generated vercel.json.
 */

export interface TranslatedPattern {
  /** vercel.json `source`, e.g. `/api/:path*`. */
  source: string;
  /** Path appended to the origin (CloudFront sends the full viewer path to the origin). */
  destPath: string;
  kind: "catch-all" | "prefix" | "exact";
}

const SAFE_PATH = /^\/[A-Za-z0-9._~\-/]*$/;

export function translatePattern(pattern: string): TranslatedPattern | null {
  if (pattern === "*" || pattern === "/*") {
    return { source: "/:path*", destPath: "/:path*", kind: "catch-all" };
  }
  if (!pattern.startsWith("/")) return null;
  if (pattern.includes("//") || pattern.split("/").includes("..")) return null;

  if (pattern.endsWith("/*")) {
    const prefix = pattern.slice(0, -2);
    if (!SAFE_PATH.test(prefix) || prefix === "") return null;
    return { source: `${prefix}/:path*`, destPath: `${prefix}/:path*`, kind: "prefix" };
  }
  if (pattern.includes("*") || pattern.includes("?")) return null;
  if (!SAFE_PATH.test(pattern)) return null;
  return { source: pattern, destPath: pattern, kind: "exact" };
}

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ORIGIN_PATH = /^(\/[A-Za-z0-9._~-]+)*$/;

export function isSafeHost(host: string): boolean {
  return host.length <= 253 && HOST.test(host.toLowerCase());
}

/** Returns a destination URL for a rewrite to `origin`, or null if anything looks unsafe. */
export function buildDestination(
  origin: Origin,
  pattern: TranslatedPattern,
  hostOverride?: string,
): string | null {
  const host = (hostOverride ?? origin.domain).toLowerCase();
  if (!isSafeHost(host)) return null;
  if (!ORIGIN_PATH.test(origin.path)) return null;
  // `.` and `..` pass the character class but would walk out of the origin path.
  if (origin.path.split("/").some((seg) => seg === "." || seg === "..")) return null;
  const scheme = origin.protocolPolicy === "http-only" || origin.kind === "s3-website" ? "http" : "https";
  return `${scheme}://${host}${origin.path}${pattern.destPath}`;
}

/** Cheap, deterministic, dependency-free string hash (cyrb53) so the engine also runs in the browser. */
export function hashString(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}
