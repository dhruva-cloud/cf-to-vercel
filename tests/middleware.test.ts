import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assess } from "../src/lib/engine/assess";
import { buildMiddleware, cloudfrontPatternSource, type MiddlewareBehavior } from "../src/lib/engine/middleware";
import type { Assessment } from "../src/lib/engine/types";
import { CLOUDFRONT_ANSWERS, tier1WithFunction } from "./helpers";

/**
 * Stands in for @vercel/functions 4.0.5 with the same headers its next(), rewrite() and ipAddress() use:
 * x-middleware-next, x-middleware-rewrite, and x-middleware-request-* plus x-middleware-override-headers.
 */
const VERCEL_FUNCTIONS_STUB = `
function headersFrom(init) {
  const h = new Headers(init && init.headers);
  const request = init && init.request && init.request.headers;
  if (request) {
    const names = [];
    new Headers(request).forEach((value, name) => {
      h.set("x-middleware-request-" + name, value);
      names.push(name);
    });
    h.set("x-middleware-override-headers", names.join(","));
  }
  return h;
}
export function next(init) {
  const h = headersFrom(init);
  h.set("x-middleware-next", "1");
  return new Response(null, { status: (init && init.status) || 200, headers: h });
}
export function rewrite(destination, init) {
  const h = headersFrom(init);
  h.set("x-middleware-rewrite", String(destination));
  return new Response(null, { status: (init && init.status) || 200, headers: h });
}
export function ipAddress(request) {
  return request.headers.get("x-real-ip") || undefined;
}
`;

type Middleware = (request: Request) => Promise<Response>;

const MIRROR = "https://cloudfront-mirror.example";
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Writes the generated files next to the stub package, as Vercel would install them, and imports middleware.js. */
async function load(files: { path: string; content: string }[]): Promise<Middleware> {
  const dir = mkdtempSync(join(tmpdir(), "cf-middleware-"));
  dirs.push(dir);
  for (const f of files) writeFileSync(join(dir, f.path), f.content);
  const pkg = join(dir, "node_modules", "@vercel", "functions");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@vercel/functions", version: "4.0.5", type: "module", exports: "./index.js" }));
  writeFileSync(join(pkg, "index.js"), VERCEL_FUNCTIONS_STUB);
  const mod = (await import(/* @vite-ignore */ pathToFileURL(join(dir, "middleware.js")).href)) as { default: Middleware; config: unknown };
  expect(mod.config).toEqual({ runtime: "nodejs" });
  return mod.default;
}

/** What the middleware did: let the request through, rewrite it, or answer it. */
function outcome(res: Response): "pass" | { rewrite: string } | [number, string | null, string | null] {
  if (res.headers.get("x-middleware-next") === "1") return "pass";
  const to = res.headers.get("x-middleware-rewrite");
  if (to) return { rewrite: to };
  return [res.status, res.headers.get("location"), res.headers.get("x-nw-edge-rule")];
}

describe("cloudfrontPatternSource", () => {
  it("is anchored and case-sensitive, with * for any run and ? for one character", () => {
    expect(cloudfrontPatternSource("*")).toBe("^.*$");
    expect(cloudfrontPatternSource("/img/*")).toBe("^/img/.*$");
    expect(cloudfrontPatternSource("img/*.png")).toBe("^/img/.*\\.png$");
    expect(cloudfrontPatternSource("/a?c")).toBe("^/a.c$");
    expect(new RegExp(cloudfrontPatternSource("/v1+(x)/*")).test("/v1+(x)/y")).toBe(true);
    expect(new RegExp(cloudfrontPatternSource("/img/*")).test("/IMG/x.png")).toBe(false);
  });
});

describe("the generated middleware runs the Northwind function the way CloudFront does", () => {
  let a: Assessment;
  let middleware: Middleware;
  let origin: string;
  beforeAll(async () => {
    a = await assess(tier1WithFunction());
    middleware = await load(a.plan.middleware!.files);
    const root = (a.plan.vercelJson.rewrites as { source: string; destination: string }[]).find((r) => r.source === "/")!;
    origin = root.destination.replace(/\/$/, "");
  });

  it("proxies the default behavior and carries its function into middleware.js, with every check passing", () => {
    expect(a.verdicts.find((v) => v.rowId === "default")?.treatment).toBe("proxied");
    expect(a.plan.middleware).toMatchObject({ patterns: ["*"], functions: ["nw-viewer-request"] });
    expect(a.plan.middleware!.files.map((f) => f.path)).toEqual(["middleware.js", "package.json"]);
    expect(JSON.parse(a.plan.middleware!.files[1].content)).toEqual({
      private: true,
      type: "module",
      dependencies: { "@vercel/functions": "4.0.5" },
    });
    expect(a.invariants.filter((r) => !r.ok)).toEqual([]);
    expect(a.invariants.find((r) => r.id === "edge-functions")?.ok).toBe(true);
  });

  it("answers every recorded path as CloudFront did: the same redirects, and the rest passed on to the origin", async () => {
    for (const [path, want] of Object.entries(CLOUDFRONT_ANSWERS)) {
      const got = outcome(await middleware(new Request(MIRROR + path)));
      if (path === "/Img/x.png") {
        // CloudFront's /img/* is case-sensitive, so this path takes the default behavior to the origin unchanged.
        // vercel.json would match /img/* without regard to case, so the middleware sends it to the origin itself.
        expect(got, path).toEqual({ rewrite: origin + "/Img/x.png" });
      } else {
        expect(got, path).toEqual(want);
      }
    }
  });

  it("adds the default behavior's response headers policy to the redirects it generates, as CloudFront does", async () => {
    const res = await middleware(new Request(MIRROR + "/Shop"));
    expect(res.status).toBe(301);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300"); // the function's own header
    const policy = a.dist.behaviors.find((b) => b.id === "default")!.responseHeaders!.headers!;
    expect(policy.length).toBeGreaterThan(2);
    for (const h of policy) expect(res.headers.get(h.key), h.key).toBe(h.value);
  });

  it("does not import Node.js modules the function does not require", () => {
    expect(a.plan.middleware!.files[0].content).not.toMatch(/node:crypto|node:querystring/);
  });
});

describe("the middleware adapter", () => {
  const ORIGIN = "https://origin.example.com";
  const behaviors: MiddlewareBehavior[] = [
    { pattern: "/static/*" },
    {
      pattern: "*",
      fn: "edge",
      origin: ORIGIN,
      headers: [
        { key: "x-frame-options", value: "DENY" },
        { key: "cache-control", value: "no-store" },
      ],
    },
  ];
  const build = (code: string) =>
    load(buildMiddleware({ distributionId: "E1ABCDEFGHIJKL", domainName: "d111abcdef.cloudfront.net", behaviors, functions: { edge: code } }));

  it("gives the function CloudFront's event: raw path and query, lowercase headers, cookies apart, the viewer's IP", async () => {
    const mw = await build("function handler(event) { return { statusCode: 200, body: JSON.stringify(event) }; }");
    const res = await mw(
      new Request(MIRROR + "/A%20b?x=1&x=2&y=%41&flag", {
        headers: { "X-Custom": "v", cookie: "a=1; b=2; a=3", "x-real-ip": "198.51.100.7" },
      }),
    );
    expect(res.status).toBe(200);
    const event = JSON.parse(await res.text());
    expect(event).toMatchObject({
      version: "1.0",
      context: { distributionId: "E1ABCDEFGHIJKL", distributionDomainName: "d111abcdef.cloudfront.net", eventType: "viewer-request" },
      viewer: { ip: "198.51.100.7" },
      request: {
        method: "GET",
        uri: "/A%20b",
        querystring: { x: { value: "1", multiValue: [{ value: "1" }, { value: "2" }] }, y: { value: "%41" }, flag: { value: "" } },
        cookies: { a: { value: "1", multiValue: [{ value: "1" }, { value: "3" }] }, b: { value: "2" } },
      },
    });
    expect(event.request.headers["x-custom"]).toEqual({ value: "v" });
    expect(event.request.headers.cookie).toBeUndefined();
  });

  it("adds the policy headers the function did not set to a response it generates", async () => {
    const mw = await build(
      "function handler() { return { statusCode: 302, headers: { location: { value: '/x' }, 'cache-control': { value: 'max-age=60' } } }; }",
    );
    const res = await mw(new Request(MIRROR + "/page"));
    expect([res.status, res.headers.get("location"), res.headers.get("cache-control"), res.headers.get("x-frame-options")]).toEqual([
      302,
      "/x",
      "max-age=60",
      "DENY",
    ]);
  });

  it("decodes a base64 body and turns response cookies into Set-Cookie", async () => {
    const mw = await build(
      "function handler() { return { statusCode: 200, body: { encoding: 'base64', data: 'aGVsbG8=' }, cookies: { s: { value: '1', attributes: 'Path=/; Secure' } } }; }",
    );
    const res = await mw(new Request(MIRROR + "/"));
    expect(await res.text()).toBe("hello");
    expect(res.headers.get("set-cookie")).toBe("s=1; Path=/; Secure");
  });

  it("rewrites to the behavior's origin when the function changes the URI or query string", async () => {
    const mw = await build(
      "function handler(event) { var r = event.request; r.uri = '/v2' + r.uri; r.querystring = { lang: { value: 'en' }, tag: { value: 'a', multiValue: [{ value: 'a' }, { value: 'b' }] } }; return r; }",
    );
    expect(outcome(await mw(new Request(MIRROR + "/page?old=1")))).toEqual({ rewrite: `${ORIGIN}/v2/page?lang=en&tag=a&tag=b` });
  });

  it("passes changed request headers and cookies on with next()", async () => {
    const mw = await build(
      "function handler(event) { var r = event.request; r.headers['x-viewer-group'] = { value: 'beta' }; delete r.cookies.tracking; return r; }",
    );
    const res = await mw(new Request(MIRROR + "/page", { headers: { cookie: "session=s1; tracking=t1" } }));
    expect(outcome(res)).toBe("pass");
    expect(res.headers.get("x-middleware-request-x-viewer-group")).toBe("beta");
    expect(res.headers.get("x-middleware-request-cookie")).toBe("session=s1");
    expect(res.headers.get("x-middleware-override-headers")?.split(",")).toEqual(expect.arrayContaining(["x-viewer-group", "cookie"]));
  });

  it("lets an unchanged request through untouched, and leaves paths of behaviors without a function to vercel.json", async () => {
    const mw = await build("function handler(event) { return event.request; }");
    const res = await mw(new Request(MIRROR + "/page?a=1", { headers: { cookie: "a=1" } }));
    expect(outcome(res)).toBe("pass");
    expect(res.headers.get("x-middleware-override-headers")).toBeNull();
    const blocked = await build("function handler() { return { statusCode: 403 }; }");
    expect(outcome(await blocked(new Request(MIRROR + "/static/app.js")))).toBe("pass");
    expect((await blocked(new Request(MIRROR + "/other"))).status).toBe(403);
  });

  it("sends a path vercel.json would match to another behavior, once case is ignored, to the origin CloudFront chose", async () => {
    const mw = await build("function handler(event) { return event.request; }");
    expect(outcome(await mw(new Request(MIRROR + "/STATIC/app.js?v=2")))).toEqual({ rewrite: `${ORIGIN}/STATIC/app.js?v=2` });
  });

  it("answers 503, as CloudFront does, when the function throws or returns something that is neither request nor response", async () => {
    expect((await (await build("function handler() { throw new Error('boom'); }"))(new Request(MIRROR + "/"))).status).toBe(503);
    expect((await (await build("function handler() { return 42; }"))(new Request(MIRROR + "/"))).status).toBe(503);
  });

  it("provides crypto through require, as CloudFront's runtime does", async () => {
    const code =
      "const crypto = require('crypto');\nfunction handler(event) { return { statusCode: 200, headers: { 'x-hash': { value: crypto.createHash('sha256').update(event.request.uri).digest('hex') } } }; }";
    const files = buildMiddleware({ behaviors, functions: { edge: code } });
    expect(files[0].content).toContain('import * as __cfCrypto from "node:crypto";');
    const res = await (await load(files))(new Request(MIRROR + "/abc"));
    expect(res.headers.get("x-hash")).toBe(createHash("sha256").update("/abc").digest("hex"));
  });

  it("fills CloudFront's viewer location headers from Vercel's when the function reads them", async () => {
    const mw = await build(
      "function handler(event) { var c = event.request.headers['cloudfront-viewer-country']; return { statusCode: 200, body: c ? c.value : 'none' }; }",
    );
    expect(await (await mw(new Request(MIRROR + "/", { headers: { "x-vercel-ip-country": "NL" } }))).text()).toBe("NL");
  });

  it("inserts the distribution's values as data: an invalid id or domain is left out, a pattern cannot break the file", async () => {
    const files = buildMiddleware({
      distributionId: 'E1"; process.exit(1); "',
      domainName: "evil.example.com",
      behaviors: [{ pattern: '/a"]); throw 1; //*' }, ...behaviors],
      functions: { edge: "function handler(event) { return { statusCode: 200, body: event.context.distributionId + '|' + event.context.distributionDomainName }; }" },
    });
    expect(files[0].content).not.toContain("process.exit");
    const res = await (await load(files))(new Request(MIRROR + "/x"));
    expect(await res.text()).toBe("|");
  });
});
