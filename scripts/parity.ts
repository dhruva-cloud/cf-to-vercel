/**
 * Compares how CloudFront and the Vercel mirror answer the same paths: the status code, the Location header and
 * any response headers you name. Run it after Deploy to Vercel to check that the generated vercel.json and
 * middleware.js behave like the distribution.
 *
 *   npm run parity -- --cloudfront https://d111111abcdef8.cloudfront.net --vercel https://cloudfront-mirror.vercel.app
 *
 * Options:
 *   --cloudfront <url>   the distribution's URL: its *.cloudfront.net domain or an alias
 *   --vercel <url>       the mirror project's URL
 *   --paths <file>       the paths to compare, one per line (# starts a comment); default: the Northwind list below
 *   --path <path>        compare this path too (repeatable)
 *   --header <name>      compare this response header too (repeatable), such as x-nw-edge-rule or cache-control
 *
 * It sends GET requests only, follows no redirect, and exits 1 when any path is answered differently. Each path is
 * sent as written, so "//tents" and "/T%65nts" reach both sides unchanged. The one exception is a path with "." or
 * ".." segments: the URL parser resolves those before sending, so such paths are skipped.
 *
 * Two differences come from Vercel normalizing the URL before any middleware runs. They are reported as "near", with
 * the reason, and do not fail the check:
 *  - Vercel answers a path with repeated slashes with its own 308 redirect to the merged path. Near when CloudFront
 *    also sends that path permanently (301 or 308) to the same place.
 *  - Vercel decodes percent-encoded letters in the query string, so a function sees "?cat=tents" for "?cat=%74ents".
 *    The URL standard (RFC 3986) treats the two as the same URL; CloudFront passes the query raw. Near when CloudFront
 *    answers the decoded URL the way Vercel answered, which costs one more request to CloudFront.
 */
import { readFileSync } from "node:fs";

/** Paths that exercise the Northwind CloudFront Function's redirects, its normalizing and the paths it passes on. */
const NORTHWIND_PATHS = [
  "/",
  "/tents",
  "/Tents",
  "/tents/",
  "//tents",
  "/T%65nts",
  "/Shop",
  "/shop",
  "/store/",
  "/Shop?x=1",
  "/Tents-And-Shelters",
  "/backpacks",
  "/footwear",
  "/?cat=tents",
  "/?cat=TENTS",
  "/?cat=packs",
  "/?cat=boots",
  "/?cat=tents&cat=boots",
  "/?cat=%74ents",
  "/?cat=nope",
  "/?CAT=tents",
  "/Product/X",
  "/product/X/",
  "/Category/Tents/",
  "/category",
  "/api",
  "/api/Health",
  "/API/Health",
  "/img/x.png",
  "/Img/x.png",
  // The mirror's own files: CloudFront sends these paths to the origin. If Vercel served the files instead, they differ.
  "/package.json",
  "/middleware.js",
];

const TIMEOUT_MS = 15_000;

interface Options {
  cloudfront: string;
  vercel: string;
  paths: string[];
  headers: string[];
}

type Answer =
  | { ok: true; status: number; location: string | null; headers: Record<string, string | null> }
  | { ok: false; error: string };

function fail(message: string): never {
  console.error(`${message}\n\nUsage: npm run parity -- --cloudfront <url> --vercel <url> [--paths <file>] [--path <path>] [--header <name>]`);
  process.exit(2);
}

/** The origin of a base URL given on the command line, such as "https://cloudfront-mirror.vercel.app". */
function baseUrl(flag: string, value: string | undefined): string {
  if (!value) fail(`Give ${flag} <url>.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail(`${flag} is not a URL: ${value}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") fail(`${flag} must be an http or https URL.`);
  if (url.pathname !== "/" || url.search || url.hash) fail(`${flag} must be a bare origin, such as https://example.vercel.app`);
  return url.origin;
}

function checkPath(path: string, where: string): string {
  if (!path.startsWith("/") || /\s/.test(path) || path.length > 2048) fail(`${where}: a path starts with "/" and has no spaces: ${path}`);
  return path;
}

function parseArgs(argv: string[]): Options {
  let cloudfront: string | undefined;
  let vercel: string | undefined;
  let file: string | undefined;
  const extra: string[] = [];
  const headers: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) fail(`${flag} needs a value.`);
    i++;
    if (flag === "--cloudfront") cloudfront = value;
    else if (flag === "--vercel") vercel = value;
    else if (flag === "--paths") file = value;
    else if (flag === "--path") extra.push(checkPath(value, "--path"));
    else if (flag === "--header") {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(value)) fail(`--header takes a header name: ${value}`);
      headers.push(value.toLowerCase());
    } else fail(`Unknown option: ${flag}`);
  }
  let paths = NORTHWIND_PATHS;
  if (file) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      fail(`Cannot read ${file}.`);
    }
    paths = text
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*/, "").trim())
      .filter(Boolean)
      .map((line, n) => checkPath(line, `${file} line ${n + 1}`));
  }
  return {
    cloudfront: baseUrl("--cloudfront", cloudfront),
    vercel: baseUrl("--vercel", vercel),
    paths: [...new Set([...paths, ...extra])],
    headers: [...new Set(headers)],
  };
}

/** A Location on the same host as the base becomes a path, so the two sides compare by where they send you. */
function sameHostLocation(location: string | null, base: string): string | null {
  if (location === null) return null;
  try {
    const url = new URL(location);
    return url.origin === base ? url.pathname + url.search : location;
  } catch {
    return location;
  }
}

async function ask(base: string, path: string, headerNames: string[]): Promise<Answer> {
  try {
    const res = await fetch(base + path, {
      redirect: "manual",
      headers: { "user-agent": "cf-to-vercel-parity" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    return {
      ok: true,
      status: res.status,
      location: sameHostLocation(res.headers.get("location"), base),
      headers: Object.fromEntries(headerNames.map((h) => [h, res.headers.get(h)])),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function describe(a: Answer): string {
  if (!a.ok) return `error: ${a.error}`;
  const parts = [String(a.status)];
  if (a.location !== null) parts.push(`→ ${a.location}`);
  for (const [name, value] of Object.entries(a.headers)) parts.push(`${name}=${value ?? "(none)"}`);
  return parts.join(" ");
}

function same(a: Answer, b: Answer): boolean {
  return a.ok && b.ok && a.status === b.status && a.location === b.location && JSON.stringify(a.headers) === JSON.stringify(b.headers);
}

/** Characters RFC 3986 lets a URL carry percent-encoded or not without changing what it means. */
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/** The path with those characters decoded in its query string, as Vercel decodes them before the middleware runs. */
function decodeUnreservedInQuery(path: string): string {
  const i = path.indexOf("?");
  if (i < 0) return path;
  const query = path.slice(i + 1).replace(/%([0-9A-Fa-f]{2})/g, (escape, hex: string) => {
    const c = String.fromCharCode(parseInt(hex, 16));
    return UNRESERVED.test(c) ? c : escape;
  });
  return path.slice(0, i + 1) + query;
}

/** Why the two answers differ, when Vercel's own URL normalization explains it; undefined when nothing does. */
async function nearReason(path: string, cf: Answer, vc: Answer, opts: Options): Promise<string | undefined> {
  const permanent = cf.ok && (cf.status === 301 || cf.status === 308);
  if (path.split("?")[0].includes("//") && permanent && vc.ok && vc.status === 308 && cf.location !== null && cf.location === vc.location) {
    return "Vercel merges repeated slashes itself";
  }
  const decoded = decodeUnreservedInQuery(path);
  if (decoded !== path && same(await ask(opts.cloudfront, decoded, opts.headers), vc)) {
    return `Vercel decodes %-encoded letters in the query; CloudFront answers ${decoded} the same way`;
  }
  return undefined;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log(`Comparing ${opts.paths.length} paths\n  CloudFront  ${opts.cloudfront}\n  Vercel      ${opts.vercel}\n`);
  let matched = 0;
  let nearly = 0;
  let differed = 0;
  let skipped = 0;
  const width = Math.min(32, Math.max(...opts.paths.map((p) => p.length)));
  for (const path of opts.paths) {
    if (/(^|\/)\.\.?(\/|\?|$)/.test(path.split("?")[0])) {
      skipped++;
      console.log(`skip  ${path.padEnd(width)}  the URL parser resolves "." and ".." before sending`);
      continue;
    }
    const [cf, vc] = await Promise.all([ask(opts.cloudfront, path, opts.headers), ask(opts.vercel, path, opts.headers)]);
    if (same(cf, vc)) {
      matched++;
      console.log(`same  ${path.padEnd(width)}  ${describe(cf)}`);
      continue;
    }
    const reason = await nearReason(path, cf, vc, opts);
    if (reason) {
      nearly++;
      console.log(`near  ${path.padEnd(width)}  cloudfront: ${describe(cf)}   vercel: ${describe(vc)}   (${reason})`);
    } else {
      differed++;
      console.log(`DIFF  ${path.padEnd(width)}  cloudfront: ${describe(cf)}   vercel: ${describe(vc)}`);
    }
  }
  const counts = [`${matched} same`, ...(nearly ? [`${nearly} near`] : []), `${differed} different`, ...(skipped ? [`${skipped} skipped`] : [])];
  console.log(`\n${counts.join(", ")}.`);
  process.exit(differed ? 1 : 0);
}

void main();
