/**
 * Builds a Vercel Routing Middleware file that runs a distribution's viewer-request CloudFront Functions
 * unchanged. Pure string generation, so it also runs in the browser.
 *
 * The generated file holds three things:
 *  - an adapter that gives each function the event CloudFront would give it (raw path and query string,
 *    lowercase headers, cookies, viewer IP) and turns the function's answer into a Vercel response;
 *  - the distribution's behaviors in CloudFront's order, because CloudFront runs a function only for the
 *    paths whose first matching behavior has it;
 *  - each function's code as read from CloudFront, in its own scope.
 *
 * When a function lets a request through, the middleware calls next() and vercel.json proxies the request
 * as it would without the middleware. The exception is a path vercel.json would give to another behavior because
 * Vercel matches paths without regard to case: that request goes to the origin CloudFront chose. Every value read
 * from the input is inserted with JSON.stringify.
 */

/** Pinned so a redeploy installs exactly what was tested. */
export const VERCEL_FUNCTIONS_VERSION = "4.0.5";

export interface MiddlewareBehavior {
  /** CloudFront path pattern. */
  pattern: string;
  /** The CloudFront Function the middleware runs on this path, if any. */
  fn?: string;
  /** Where a request goes when the function changes its URI: the origin's base URL. Missing means this host. */
  origin?: string;
  /** The behavior's response headers policy. CloudFront adds it to responses a function generates too. */
  headers?: { key: string; value: string }[];
}

export interface MiddlewareFile {
  path: string;
  content: string;
}

/** How each function's code is wrapped. function-code.ts compiles the same wrapper to check the code. */
export const wrapFunctionCode = (text: string) => `(function (require) {\n${text}\n;return handler;\n})`;

/** CloudFront path pattern as an anchored, case-sensitive regex source: "*" is any run of characters, "?" one character. */
export function cloudfrontPatternSource(pattern: string): string {
  const p = pattern === "*" || pattern.startsWith("/") ? pattern : `/${pattern}`;
  const body = [...p].map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\]/g, "\\$&"))).join("");
  return `^${body}$`;
}

// The adapter is plain JavaScript without imports; the generated file passes the helpers in.
// It uses no template literals, so it can sit inside String.raw unchanged.
const ADAPTER = String.raw`
const __cfOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const __cfDefine = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
function __cfAdd(o, k, value) {
  const cur = __cfOwn(o, k) ? o[k] : undefined;
  if (!cur) return __cfDefine(o, k, { value: value });
  if (!cur.multiValue) cur.multiValue = [{ value: cur.value }];
  cur.multiValue.push({ value: value });
}

// CloudFront gives a function the query string raw: names and values are not percent-decoded,
// and a repeated name keeps its first value in "value" and all of them in "multiValue".
function __cfQuery(search) {
  const out = {};
  const s = search.startsWith("?") ? search.slice(1) : search;
  for (const part of s ? s.split("&") : []) {
    if (!part) continue;
    const i = part.indexOf("=");
    __cfAdd(out, i < 0 ? part : part.slice(0, i), i < 0 ? "" : part.slice(i + 1));
  }
  return out;
}

function __cfCookies(header) {
  const out = {};
  for (const part of header ? header.split(";") : []) {
    const p = part.trim();
    if (!p) continue;
    const i = p.indexOf("=");
    __cfAdd(out, i < 0 ? p : p.slice(0, i).trim(), i < 0 ? "" : p.slice(i + 1).trim());
  }
  return out;
}

// CloudFront's viewer location headers, filled from Vercel's own when a function reads them.
const __cfGeo = [
  ["cloudfront-viewer-country", "x-vercel-ip-country"],
  ["cloudfront-viewer-country-region", "x-vercel-ip-country-region"],
  ["cloudfront-viewer-city", "x-vercel-ip-city"],
  ["cloudfront-viewer-postal-code", "x-vercel-ip-postal-code"],
  ["cloudfront-viewer-latitude", "x-vercel-ip-latitude"],
  ["cloudfront-viewer-longitude", "x-vercel-ip-longitude"],
  ["cloudfront-viewer-time-zone", "x-vercel-ip-timezone"],
];

function __cfEvent(request, url, meta, ip) {
  const headers = {};
  // Header names arrive lowercase. CloudFront moves the cookie header into "cookies".
  request.headers.forEach(function (value, name) {
    if (name !== "cookie") __cfDefine(headers, name, { value: value });
  });
  if (meta.geo) {
    for (const [cf, vercel] of __cfGeo) {
      const v = request.headers.get(vercel);
      if (v && !__cfOwn(headers, cf)) __cfDefine(headers, cf, { value: v });
    }
  }
  return {
    version: "1.0",
    context: {
      distributionDomainName: meta.domainName,
      distributionId: meta.distributionId,
      eventType: "viewer-request",
      requestId: request.headers.get("x-vercel-id") || crypto.randomUUID(),
    },
    viewer: { ip: ip || "" },
    request: {
      method: request.method,
      uri: url.pathname,
      querystring: __cfQuery(url.search),
      headers: headers,
      cookies: __cfCookies(request.headers.get("cookie")),
    },
  };
}

const __cfValues = (h) => (h && Array.isArray(h.multiValue) && h.multiValue.length ? h.multiValue : h ? [h] : []);

function __cfResponse(result, policyHeaders) {
  const headers = new Headers();
  for (const [name, h] of Object.entries(result.headers || {})) {
    for (const v of __cfValues(h)) if (v && v.value !== undefined) headers.append(name, String(v.value));
  }
  for (const [name, c] of Object.entries(result.cookies || {})) {
    for (const v of __cfValues(c)) headers.append("set-cookie", name + "=" + v.value + (v.attributes ? "; " + v.attributes : ""));
  }
  // CloudFront adds the behavior's response headers policy to the responses a function generates.
  for (const h of policyHeaders) if (!headers.has(h.key)) headers.set(h.key, h.value);
  let body = null;
  if (typeof result.body === "string") body = result.body;
  else if (result.body && typeof result.body.data === "string") {
    body = result.body.encoding === "base64" ? Uint8Array.from(atob(result.body.data), (c) => c.charCodeAt(0)) : result.body.data;
  }
  return new Response(body, { status: result.statusCode, headers: headers });
}

function __cfQueryString(q) {
  const parts = [];
  for (const [name, v] of Object.entries(q || {})) {
    for (const x of __cfValues(v)) parts.push(x.value === "" ? name : name + "=" + x.value);
  }
  return parts.length ? "?" + parts.join("&") : "";
}

function __cfRequestHeaders(req) {
  const h = new Headers();
  for (const [name, v] of Object.entries(req.headers || {})) for (const x of __cfValues(v)) h.append(name, String(x.value));
  const cookies = [];
  for (const [name, c] of Object.entries(req.cookies || {})) for (const x of __cfValues(c)) cookies.push(name + "=" + x.value);
  if (cookies.length) h.set("cookie", cookies.join("; "));
  return h;
}

const __cfFailed = (name) => {
  console.error("CloudFront function failed", name);
  // CloudFront answers 503 when a function fails.
  return new Response("The CloudFront function failed.", { status: 503 });
};

async function __cfRun(request, behaviors, functions, meta, helpers) {
  const url = new URL(request.url);
  // CloudFront picks the first behavior whose path pattern matches, then runs that behavior's function.
  const b = behaviors.find((x) => x.re.test(url.pathname));
  if (!b || !b.fn) return helpers.next();
  const event = __cfEvent(request, url, meta, helpers.ipAddress(request));
  const before = JSON.stringify(event.request);
  let result;
  try {
    result = await functions[b.fn](event);
  } catch (e) {
    return __cfFailed(b.fn);
  }
  if (!result || typeof result !== "object") return __cfFailed(b.fn);
  if ("statusCode" in result) {
    try {
      return __cfResponse(result, b.headers);
    } catch (e) {
      return __cfFailed(b.fn);
    }
  }
  // The function returned the request, possibly changed.
  const was = JSON.parse(before);
  const sameTarget = result.uri === was.uri && JSON.stringify(result.querystring || {}) === JSON.stringify(was.querystring);
  const sameHeaders =
    JSON.stringify(result.headers || {}) === JSON.stringify(was.headers) &&
    JSON.stringify(result.cookies || {}) === JSON.stringify(was.cookies);
  const init = sameHeaders ? undefined : { request: { headers: __cfRequestHeaders(result) } };
  if (sameTarget) {
    // Vercel matches vercel.json's paths without regard to case; CloudFront's path patterns are case-sensitive.
    // When an earlier behavior matches once case is ignored, vercel.json would send the request there, so it
    // goes to the origin of the behavior CloudFront chose instead.
    const elsewhere = b.origin && behaviors.find((x) => x.anyCase.test(url.pathname)) !== b;
    if (!elsewhere) return helpers.next(init);
    return helpers.rewrite(new URL(b.origin + url.pathname + url.search), init);
  }
  // A changed URI still goes to the origin of the behavior CloudFront already chose.
  const target = (b.origin || url.origin) + result.uri + __cfQueryString(result.querystring);
  return helpers.rewrite(new URL(target), init);
}
`;

const DISTRIBUTION_ID = /^[A-Z0-9]{8,20}$/;
const CLOUDFRONT_NAME = /^[a-z0-9]{1,64}\.cloudfront\.net$/;

export function buildMiddleware(a: {
  distributionId?: string;
  domainName?: string;
  behaviors: MiddlewareBehavior[];
  /** Function code by name. */
  functions: Record<string, string>;
}): MiddlewareFile[] {
  const codes = Object.values(a.functions);
  const usesRequire = codes.some((code) => /\brequire\s*\(/.test(code));
  const geo = codes.some((code) => /cloudfront-viewer-/i.test(code));
  const id = a.distributionId && DISTRIBUTION_ID.test(a.distributionId) ? a.distributionId : "";
  const domainName = a.domainName && CLOUDFRONT_NAME.test(a.domainName.toLowerCase()) ? a.domainName.toLowerCase() : "";

  const table = a.behaviors
    .map((b) =>
      [
        "  {",
        ` pattern: ${JSON.stringify(b.pattern)},`,
        ` re: new RegExp(${JSON.stringify(cloudfrontPatternSource(b.pattern))}),`,
        ` anyCase: new RegExp(${JSON.stringify(cloudfrontPatternSource(b.pattern))}, "i"),`,
        ` fn: ${JSON.stringify(b.fn ?? null)},`,
        ` origin: ${JSON.stringify(b.origin ?? null)},`,
        ` headers: ${JSON.stringify(b.fn ? (b.headers ?? []) : [])}`,
        " },",
      ].join(""),
    )
    .join("\n");

  const fns = Object.entries(a.functions)
    .map(([name, code]) => `  ${JSON.stringify(name)}: ${wrapFunctionCode(code)}(__cfRequire),`)
    .join("\n");

  const lines = [
    `// Generated by cf-to-vercel from CloudFront distribution ${id || "(id unknown)"}.`,
    "// Runs the distribution's viewer-request CloudFront Functions, unchanged, before Vercel serves the request.",
    "// When a function lets a request through, vercel.json proxies it as before.",
    'import { next, rewrite, ipAddress } from "@vercel/functions";',
    ...(usesRequire ? ['import * as __cfCrypto from "node:crypto";', 'import * as __cfQuerystring from "node:querystring";'] : []),
    "",
    'export const config = { runtime: "nodejs" };',
    ADAPTER,
    "// CloudFront Functions may require these two modules; Node.js provides the same ones.",
    "const __cfRequire = (name) => {",
    ...(usesRequire ? ['  if (name === "crypto") return __cfCrypto;', '  if (name === "querystring") return __cfQuerystring;'] : []),
    '  throw new Error("Module not available outside CloudFront: " + name);',
    "};",
    "",
    "// The distribution's behaviors in CloudFront's order. A behavior without a function is left to vercel.json.",
    "const __cfBehaviors = [",
    table,
    "];",
    "",
    "// Function code read from CloudFront (LIVE stage). Each function runs in its own scope.",
    "const __cfFunctions = {",
    fns,
    "};",
    "",
    `const __cfMeta = ${JSON.stringify({ distributionId: id, domainName, geo })};`,
    "",
    "export default function middleware(request) {",
    "  return __cfRun(request, __cfBehaviors, __cfFunctions, __cfMeta, { next, rewrite, ipAddress });",
    "}",
    "",
  ];

  const pkg = {
    private: true,
    // Vercel needs ES modules for middleware in a project without a framework.
    type: "module",
    dependencies: { "@vercel/functions": VERCEL_FUNCTIONS_VERSION },
  };

  return [
    { path: "middleware.js", content: lines.join("\n") },
    { path: "package.json", content: `${JSON.stringify(pkg, null, 2)}\n` },
  ];
}
