import type { Behavior, Distribution, Origin, OriginKind } from "../cloudfront/types";
import { vercelRegionFor } from "../vercel/regions";
import { buildMiddleware, type MiddlewareBehavior } from "./middleware";
import { buildDestination, isSafeHost, translatePattern, type TranslatedPattern } from "./patterns";
import { defaultOptionFor, runsAsMiddleware } from "./rules";
import type {
  ControlItem,
  DecisionItem,
  FirewallSpec,
  MiddlewarePlan,
  MoveItem,
  OptionId,
  Plan,
  RolloutStep,
  Row,
  Snippet,
  StayItem,
  Treatment,
  TtlItem,
  Verdict,
} from "./types";

/**
 * Pure, deterministic plan generator ("code builds").
 *
 * It emits only vercel.json constructs that were checked against Vercel's docs:
 * `rewrites` to external origins, `redirects`, and `headers` (cache control). Anything that
 * relies on a construct whose interaction is unverified (for example `routes` transforms next to
 * `rewrites`) is emitted as a clearly labelled reference snippet, never merged silently.
 * It never executes anything and never reads secrets: origin custom headers are known by name only.
 */

const SCHEMA_URL = "https://openapi.vercel.sh/vercel.json";
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const PLACEHOLDER_HOST = "replace-with-distribution-id.cloudfront.net";
const CLOUDFRONT_NAME = /^[a-z0-9]{1,64}\.cloudfront\.net$/;

/** The distribution's own cloudfront.net name for the plan's sentences. Any other value read from the input is not quoted. */
function cloudfrontName(dist: Distribution, fallback: string): string {
  const name = dist.domainName?.toLowerCase();
  return name && CLOUDFRONT_NAME.test(name) ? name : fallback;
}

interface RewriteEntry {
  source: string;
  destination: string;
}
interface RedirectEntry {
  source: string;
  destination: string;
  permanent: false;
}
interface HeaderEntry {
  source: string;
  headers: { key: string; value: string }[];
}

function baseDomain(aliases: string[]): string | undefined {
  const cands = aliases.filter((a) => !a.startsWith("*.") && isSafeHost(a));
  if (!cands.length) return undefined;
  const sorted = [...cands].sort(
    (a, b) => a.split(".").length - b.split(".").length || a.length - b.length,
  );
  return sorted[0].replace(/^www\./, "");
}

function hostLabel(row: Row): string {
  if (row.id === "default") return "legacy";
  const seg = row.pattern.split("/").filter(Boolean)[0] ?? "";
  const label = seg.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20);
  return label || "origin";
}

function ttlFor(
  b: Behavior,
): { note: string; flagged: boolean; header?: { key: string; value: string } } {
  const { source, minTtl: min, defaultTtl: def, maxTtl: max, policyName } = b.cache;
  if (source === "unknown") {
    return {
      note: "CloudFront cache TTLs could not be determined from the config, so nothing was carried over. Read the cache policy and set caching on the origin or in vercel.json by hand.",
      flagged: true,
    };
  }
  if (max === 0 && (def ?? 0) === 0) {
    return {
      note: `CloudFront does not cache this path (${policyName ?? "TTL 0"}). The header below stops Vercel caching upstream responses for it.`,
      flagged: false,
      header: { key: "x-vercel-enable-rewrite-caching", value: "0" },
    };
  }
  if (min !== undefined && max !== undefined && def !== undefined && min === max && def === max && max > 0) {
    return {
      note: `CloudFront forces a ${max}s TTL here. The header below overrides the origin's caching headers on Vercel to match.`,
      flagged: false,
      header: { key: "CDN-Cache-Control", value: `max-age=${max}` },
    };
  }
  return {
    note: `CloudFront honors the origin's Cache-Control within ${min ?? "?"}-${max ?? "?"}s and uses ${def ?? "?"}s when the origin sends none. Vercel's CDN also honors the origin's caching headers (default for projects created on or after 2026-04-06), but no "default when absent" setting was verified, so make the origin send Cache-Control explicitly.`,
    flagged: false,
  };
}

function routeSrcAndDest(origin: Origin, t: TranslatedPattern): { src: string; dest: string } | null {
  const scheme = origin.protocolPolicy === "http-only" ? "http" : "https";
  if (!isSafeHost(origin.domain)) return null;
  const base = `${scheme}://${origin.domain.toLowerCase()}${origin.path}`;
  const esc = (s: string) => s.replace(/\./g, "\\.");
  if (t.kind === "catch-all") return { src: "/(.*)", dest: `${base}/$1` };
  if (t.kind === "prefix") {
    const prefix = t.source.replace(/\/:path\*$/, "");
    return { src: `${esc(prefix)}/(.*)`, dest: `${base}${prefix}/$1` };
  }
  return { src: esc(t.source), dest: `${base}${t.source}` };
}

function envName(header: string): string {
  return `CF_ORIGIN_${header.toUpperCase().replace(/-/g, "_")}`;
}

function headerSnippet(
  origin: Origin,
  patterns: TranslatedPattern[],
  headerNames: string[],
  reason: "existing" | "new",
): Snippet | null {
  const routes = patterns
    .map((t) => routeSrcAndDest(origin, t))
    .filter((x): x is { src: string; dest: string } => !!x)
    .map((r) => ({
      ...r,
      transforms: headerNames.map((h) => ({
        type: "request.headers",
        op: "set",
        target: { key: h },
        args: `$${envName(h)}`,
        env: [envName(h)],
      })),
    }));
  if (!routes.length) return null;
  const body = JSON.stringify({ $schema: SCHEMA_URL, routes }, null, 2);
  return {
    title:
      reason === "existing"
        ? `Header CloudFront sends to ${origin.id} today (${headerNames.join(", ")})`
        : `Shared-secret header for ${origin.id}`,
    language: "json",
    body,
    note:
      "Reference only, following Vercel's documented `routes` transform pattern. It is not merged into vercel.json because precedence between `routes` and `rewrites` was not verified. If you adopt it, express every proxy rule for this origin as `routes`, in order, and remove the matching `rewrites`. Store the value in the listed environment variable(s); this tool never saw it.",
  };
}

function workFor(kind: OriginKind, option: OptionId | undefined): string {
  if (option === "recreate-as-firewall-rule") {
    return "Recreate the edge function's gate as a Firewall custom rule (see the Firewall tab). Read the function code first; the config only holds its ARN.";
  }
  if (option === "recreate-in-app") {
    return "Re-implement the edge function in the app's request-time code (proxy.ts) and replay the original function's test cases against it.";
  }
  if (kind.startsWith("s3")) {
    return "Ship these files with the app build (public/ folder, or Vercel Blob for uploaded files), point CI at the new location, verify, then retire the bucket path.";
  }
  return "Re-implement this path as a Next.js route or Function. Keep data in AWS and reach it over OIDC. Retire the origin after traffic is verified.";
}

export function buildPlan(dist: Distribution, rows: Row[], verdicts: Verdict[]): Plan {
  const vByRow = new Map(verdicts.map((v) => [v.rowId, v]));
  const behaviors = new Map(dist.behaviors.map((b) => [b.id, b]));
  const origins = new Map(dist.origins.map((o) => [o.id, o]));

  const rewrites: RewriteEntry[] = [];
  const redirects: RedirectEntry[] = [];
  const headers: HeaderEntry[] = [];
  const firewall: FirewallSpec[] = [];
  const snippets: Snippet[] = [];
  const stays: StayItem[] = [];
  const moves: MoveItem[] = [];
  const decisions: DecisionItem[] = [];
  const ttl: TtlItem[] = [];
  const todos: string[] = [];
  const notes: string[] = [];
  /** One entry per distinct sentence, with every path it applies to. */
  const riskEntries: { patterns: string[]; text: string }[] = [];
  const controls: ControlItem[] = [];
  const counts: Record<Treatment, number> = { moves: 0, proxied: 0, stays: 0, decide: 0 };
  const referenced = new Set<string>();
  let catchAllHeaders = false;
  const proxiedByOrigin = new Map<string, TranslatedPattern[]>();
  const hostnames = new Set<string>();
  const regions: string[] = [];
  /** Behaviors whose CloudFront Function the middleware runs, with the origin a changed URI goes to. */
  const carried = new Map<string, { fn: string; origin?: string }>();
  const base = baseDomain(dist.aliases);
  const domain = base ?? "example.com";

  const addRisk = (row: Row, text: string) => {
    // A verdict carries a shortened copy of a row's risk; the two count as the same sentence.
    const same = riskEntries.find((e) => e.text.startsWith(text) || text.startsWith(e.text));
    if (!same) {
      riskEntries.push({ patterns: [row.pattern], text });
      return;
    }
    if (text.length > same.text.length) same.text = text;
    if (!same.patterns.includes(row.pattern)) same.patterns.push(row.pattern);
  };

  /** One vercel.json `headers` entry per source; a second rule for the same path adds to it. */
  const addHeaders = (source: string, list: { key: string; value: string }[]) => {
    if (!list.length) return;
    const entry = headers.find((h) => h.source === source);
    if (!entry) {
      headers.push({ source, headers: list.map((h) => ({ ...h })) });
      return;
    }
    for (const h of list) {
      if (!entry.headers.some((x) => x.key.toLowerCase() === h.key.toLowerCase())) entry.headers.push({ ...h });
    }
  };

  for (const row of rows) {
    const v = vByRow.get(row.id);
    const origin = origins.get(row.originId);
    const b = behaviors.get(row.id);
    if (!v || !origin || !b) continue;
    counts[v.treatment] += 1;
    const t = translatePattern(row.pattern);
    const option = v.option ?? defaultOptionFor(row, v.treatment);
    for (const r of v.risks) addRisk(row, r);

    // A carried function keeps running in front of the path, whether Vercel proxies it or the app now serves it.
    if (runsAsMiddleware(b) && (v.treatment === "proxied" || v.treatment === "moves")) {
      let originBase: string | undefined;
      if (v.treatment === "proxied") {
        const viaCf = option === "via-cloudfront-host";
        const target: Origin = viaCf ? { ...origin, path: "", protocolPolicy: "https-only", kind: "custom-http" } : origin;
        const host = viaCf ? (dist.domainName ?? PLACEHOLDER_HOST) : undefined;
        originBase = buildDestination(target, { source: "/", destPath: "", kind: "exact" }, host) ?? undefined;
      }
      carried.set(b.id, { fn: b.edgeFunctions[0].name, origin: originBase });
    }

    switch (v.treatment) {
      case "proxied": {
        referenced.add(origin.id);
        if (origin.awsRegion) regions.push(origin.awsRegion);
        if (!t) {
          todos.push(
            `[${row.pattern}] CloudFront pattern cannot be translated automatically (only "*", "/prefix/*" and exact paths are). Write this rewrite by hand.`,
          );
          break;
        }
        const viaCf = option === "via-cloudfront-host";
        const target: Origin = viaCf
          ? { ...origin, path: "", protocolPolicy: "https-only", kind: "custom-http" }
          : origin;
        const host = viaCf ? (dist.domainName ?? PLACEHOLDER_HOST) : undefined;
        const dest = buildDestination(target, t, host);
        if (!dest) {
          todos.push(
            `[${row.pattern}] The origin domain or OriginPath looks unusual, so no rewrite was emitted. Review "${origin.id}" by hand.`,
          );
          break;
        }
        // Vercel does not apply the catch-all "/:path*" to the root path itself (checked on a deployment that
        // holds only vercel.json: "/" answered NOT_FOUND while "/anything" was proxied), so "/" gets its own rule.
        if (t.kind === "catch-all" && dest.endsWith("/:path*")) {
          rewrites.push({ source: "/", destination: dest.slice(0, -":path*".length) });
        }
        rewrites.push({ source: t.source, destination: dest });
        if (viaCf && !dist.domainName) {
          todos.push(`[${row.pattern}] Replace ${PLACEHOLDER_HOST} with the distribution's cloudfront.net domain.`);
        }
        const tt = ttlFor(b);
        ttl.push({ rowId: row.id, pattern: row.pattern, note: tt.note, flagged: tt.flagged });
        if (tt.header) addHeaders(t.source, [tt.header]);
        const rh = b.responseHeaders;
        if (rh) {
          if (rh.headers && rh.headers.length) addHeaders(t.source, rh.headers);
          else if (!rh.headers) {
            todos.push(
              `[${row.pattern}] A response headers policy (${rh.policyId}) is attached, but its contents were not read, so no headers were carried over. Copy its headers into vercel.json by hand.`,
            );
          }
          for (const u of rh.untranslated) todos.push(`[${row.pattern}] Response headers policy: ${u}.`);
          if (t.kind === "catch-all" && rh.headers?.length) catchAllHeaders = true;
        }
        proxiedByOrigin.set(origin.id, [...(proxiedByOrigin.get(origin.id) ?? []), t]);
        if (origin.path) {
          addRisk(row, `CloudFront added OriginPath "${origin.path}" to origin requests; the rewrite keeps it in the destination.`);
        }
        for (const r of row.risks) addRisk(row, r);
        break;
      }

      case "stays": {
        referenced.add(origin.id);
        for (const m of b.failover?.members ?? []) referenced.add(m);
        const label = hostLabel(row);
        const hostname = option === "dedicated-hostname" || option === "keep-in-aws" ? `${label}.${domain}` : undefined;
        stays.push({
          rowId: row.id,
          pattern: row.pattern,
          origin: origin.domain,
          why: v.rationale,
          hostname,
        });
        if (hostname) {
          hostnames.add(hostname);
          if (t && t.kind !== "catch-all") {
            redirects.push({
              source: t.source,
              destination: `https://${hostname}${t.destPath}`,
              permanent: false,
            });
          } else {
            todos.push(
              `[${row.pattern}] The whole hostname's default traffic stays on CloudFront; there is no path to redirect from. Decide which hostname stays on CloudFront and which one moves.`,
            );
          }
        }
        for (const r of row.risks.slice(0, 1)) addRisk(row, r);
        break;
      }

      case "moves": {
        moves.push({ rowId: row.id, pattern: row.pattern, origin: origin.domain, work: workFor(origin.kind, option) });
        if (b.responseHeaders) {
          const names = b.responseHeaders.headers?.map((h) => h.key).join(", ");
          todos.push(
            `[${row.pattern}] CloudFront adds response headers here through a policy${names ? ` (${names})` : " whose contents were not read"}. Set the same headers in the app (next.config headers() or proxy.ts) for what moves.`,
          );
        }
        if (option === "recreate-as-firewall-rule") {
          const pathCond =
            t && t.kind === "prefix"
              ? `Request path starts with ${t.source.replace(/\/:path\*$/, "")}`
              : t && t.kind === "exact"
                ? `Request path equals ${t.source}`
                : "Applies to every path";
          firewall.push({
            id: `recreate-${row.id}`,
            title: `Recreate edge function gate for ${row.pattern}`,
            conditions: [pathCond, "AND the condition the function enforces, for example: IP address is not any of ALLOWLIST_CIDRS (copy the list from the function code)"],
            rollout: ["Create with action Log and watch matching traffic from an allowed and an unlisted network", "Switch to Deny only after the Log results match the old function's behavior"],
            notes: ["The function code is not in the CloudFront config, so the actual condition is a placeholder here."],
          });
        }
        break;
      }

      case "decide": {
        referenced.add(origin.id);
        for (const m of b.failover?.members ?? []) referenced.add(m);
        decisions.push({
          rowId: row.id,
          pattern: row.pattern,
          suggested: v.option ?? row.suggestedOption,
          options: row.options,
        });
        for (const r of row.risks.slice(0, 5)) addRisk(row, r);
        break;
      }
    }
  }

  // Origin headers CloudFront sends today must be replicated, or the origin rejects Vercel.
  for (const [originId, patterns] of proxiedByOrigin) {
    const origin = origins.get(originId);
    if (!origin) continue;
    const names = origin.customHeaderNames.filter((h) => HEADER_NAME.test(h));
    if (names.length) {
      const s = headerSnippet(origin, patterns, names, "existing");
      if (s) snippets.push(s);
    }
  }
  for (const row of rows) {
    const v = vByRow.get(row.id);
    const origin = origins.get(row.originId);
    const t = translatePattern(row.pattern);
    if (v?.treatment === "proxied" && v.option === "expose-with-secret-header" && origin && t) {
      const s = headerSnippet(origin, [t], ["x-origin-secret"], "new");
      if (s && !snippets.some((x) => x.title === s.title)) snippets.push(s);
    }
  }

  // Controls that live on the distribution rather than on a behavior.
  if (dist.wafAclArn) {
    controls.push({
      id: "waf",
      title: "AWS WAF web ACL attached",
      where: "firewall",
      detail: "Rules are not in the CloudFront config. Export them and map each to a Firewall custom rule, managed ruleset or rate limit.",
    });
    firewall.push({
      id: "port-waf",
      title: "Port the AWS WAF web ACL",
      conditions: ["Export the ACL's rules (AWS console or `aws wafv2 get-web-acl`), then map each rule by hand"],
      rollout: ["Create each mapped rule with action Log first", "Compare against WAF logs, then switch to Deny or rate limit"],
      notes: [
        "The ACL stays attached to any hostname that is still served by CloudFront.",
        "Custom rules can log, deny, challenge, bypass or rate-limit.",
      ],
    });
  }
  if (dist.geo) {
    const list = dist.geo.countries.join(", ") || "(none listed)";
    const cond =
      dist.geo.type === "whitelist"
        ? `Country is not any of ${list}`
        : `Country is any of ${list}`;
    controls.push({
      id: "geo",
      title: `Geo restriction (${dist.geo.type})`,
      where: "firewall",
      detail: `CloudFront ${dist.geo.type}s ${list}. Recreate as a Firewall custom rule.`,
    });
    firewall.push({
      id: "geo-restriction",
      title: `Recreate geo restriction (${dist.geo.type})`,
      conditions: [cond],
      rollout: ["Create with action Log and watch which countries match", "Switch to Deny once the matches are the ones you expect"],
      notes: ["Country is evaluated from the client IP."],
    });
  }
  if (dist.customErrors.length) {
    controls.push({
      id: "errors",
      title: `${dist.customErrors.length} custom error response(s)`,
      where: "todo",
      detail: "Recreate as app-level error pages.",
    });
    for (const e of dist.customErrors) {
      todos.push(
        `Custom error response ${e.code} -> ${e.pagePath ?? "(no page)"} (response code ${e.responseCode ?? e.code}, cached ${e.minTtl ?? "default"}s): recreate as an app error page.`,
      );
    }
  }
  if (dist.aliases.length) {
    controls.push({
      id: "aliases",
      title: `${dist.aliases.length} alternate domain name(s)`,
      where: "dns",
      detail: `Add ${dist.aliases.join(", ")} to the Vercel project, then move DNS one hostname at a time.`,
    });
  }

  for (const h of hostnames) {
    todos.push(`Create ${h} (CNAME to the CloudFront distribution), add it as an alternate domain name, and cover it with an ACM certificate in us-east-1.`);
  }
  // Only a dedicated hostname uses the base domain, so the placeholder is worth a to-do only when one was made.
  if (!base && hostnames.size) {
    todos.unshift("No usable alias in the config, so example.com is used as a placeholder base domain for the dedicated hostnames. Replace it.");
  }
  if (!dist.aliases.length) {
    todos.push(
      `The distribution has no alternate domain name, so visitors use ${cloudfrontName(dist, "its cloudfront.net name")}, which only CloudFront can answer. Add the domain the site will use to the Vercel project; the old address keeps reaching CloudFront until the distribution is disabled.`,
    );
  }

  // General notes.
  if (rewrites.length) {
    notes.push(
      "Rewrites are matched in order and the first match wins, so they follow CloudFront's precedence with the catch-all last.",
      "Per the vercel.json docs, rewrites check the filesystem first: a path that exists in the Vercel project is served from the project even if a rewrite also matches. Keep migrated paths unique.",
      "Vercel forwards visitor-identifying headers (x-forwarded-for, x-real-ip, x-forwarded-host, x-forwarded-proto) to the origin. Make each origin trust them only from Vercel.",
    );
  }
  if (catchAllHeaders) {
    notes.push(
      'The `headers` entry for the catch-all source matches every path, including paths that other CloudFront behaviors served (for example /api/* or static assets), so check that every header is harmless there.',
    );
  }
  if (rewrites.length) {
    notes.push("Caching: for projects created on or after 2026-04-06 the CDN honors the origin's caching headers on external rewrites; older projects must opt in.");
  }
  const regionCounts = new Map<string, number>();
  for (const r of regions) regionCounts.set(r, (regionCounts.get(r) ?? 0) + 1);
  const topRegion = [...regionCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const vRegion = vercelRegionFor(topRegion);
  if (topRegion && vRegion) {
    notes.push(
      `If you add Vercel Functions that call AWS in ${topRegion}, pin them near it with "regions": ["${vRegion}"]. That setting applies to Functions, not to CDN rewrites; this tool did not verify that rewrites are region-pinned.`,
    );
  }

  const retiredOrigins = dist.origins.filter((o) => !referenced.has(o.id)).map((o) => o.id);
  const risks = riskEntries.map((e) => `[${e.patterns.join(", ")}] ${e.text}`);

  // vercel.json applies every matching `headers` entry. An entry whose headers are all in the catch-all
  // entry already (same key, same value) changes nothing, so it is left out.
  const catchAll = headers.find((h) => h.source === "/:path*");
  const coveredBy = (e: HeaderEntry, c: HeaderEntry) =>
    e.headers.every((h) => c.headers.some((x) => x.key.toLowerCase() === h.key.toLowerCase() && x.value === h.value));
  const headerEntries = catchAll ? headers.filter((h) => h === catchAll || !coveredBy(h, catchAll)) : headers;
  // The same root-path gap as the rewrites: "/" gets the catch-all's headers explicitly.
  if (catchAll && !headerEntries.some((h) => h.source === "/")) {
    headerEntries.splice(headerEntries.indexOf(catchAll), 0, { source: "/", headers: catchAll.headers.map((h) => ({ ...h })) });
  }

  const json: Record<string, unknown> = { $schema: SCHEMA_URL };
  if (rewrites.length) json.rewrites = rewrites;
  if (redirects.length) json.redirects = redirects;
  if (headerEntries.length) json.headers = headerEntries;

  const middleware = carried.size ? buildMiddlewarePlan(dist, carried) : undefined;

  const rollout = buildRollout({
    dist,
    rewrites,
    firewall,
    snippets,
    hostnames: [...hostnames],
    decisions: decisions.length,
    retired: retiredOrigins,
    middleware,
  });

  return {
    vercelJson: json,
    vercelJsonText: JSON.stringify(json, null, 2),
    ...(middleware ? { middleware } : {}),
    firewall,
    snippets,
    stays,
    moves,
    decisions,
    retiredOrigins,
    ttl,
    controls,
    todos,
    notes,
    risks,
    rollout,
    counts,
  };
}

/** The middleware files and what to say about them. Behaviors keep CloudFront's order: the first match wins. */
function buildMiddlewarePlan(dist: Distribution, carried: Map<string, { fn: string; origin?: string }>): MiddlewarePlan {
  const functions: Record<string, string> = {};
  const behaviors: MiddlewareBehavior[] = dist.behaviors.map((b) => {
    const c = carried.get(b.id);
    const f = b.edgeFunctions[0];
    if (!c || !f?.code?.text) return { pattern: b.pattern };
    functions[f.name] = f.code.text;
    return { pattern: b.pattern, fn: f.name, origin: c.origin, headers: b.responseHeaders?.headers ?? [] };
  });
  const names = Object.keys(functions);
  const patterns = behaviors.filter((b) => b.fn).map((b) => b.pattern);
  const list = (xs: string[]) => xs.map((x) => `"${x}"`).join(", ");
  return {
    files: buildMiddleware({ distributionId: dist.id, domainName: dist.domainName, behaviors, functions }),
    patterns,
    functions: names,
    notes: [
      `middleware.js runs the CloudFront Function ${list(names)} on ${list(patterns)} before Vercel serves the request. It gives the function the event CloudFront would give it and turns the function's answer into a Vercel response. When the function lets a request through, vercel.json handles it as before.`,
      "The code was read from CloudFront's LIVE stage when this assessment ran. After you publish a change in CloudFront, assess again or deploy again to pick it up.",
      'Put middleware.js and package.json in the root of the Vercel project. package.json installs @vercel/functions and sets "type": "module", which Vercel needs for middleware in a project without a framework.',
      "Known differences: Vercel answers a path with repeated slashes (//tents) with its own 308 redirect to the merged path before the middleware runs, where CloudFront runs the function on it. Vercel resolves . and .. path segments before the middleware runs (browsers do this before sending anyway). Vercel also decodes percent-encoded letters in the query string (?cat=%74ents reaches the function as ?cat=tents), where CloudFront passes the query string raw; encoded & and = stay encoded on both, so parameters split the same way. CloudFront's limits on a function (about 1 ms of compute, 10 KB of code, no network access) do not apply: on Vercel the code runs with the middleware's Node.js access, so treat publishing the function in CloudFront like deploying the Vercel project. CloudFront-only request headers are not added, except the viewer location headers (cloudfront-viewer-country and similar), which are filled from Vercel's x-vercel-ip-* headers when the function reads them.",
      "Vercel matches vercel.json's paths without regard to case, while CloudFront's path patterns are case-sensitive. So when the function lets a request through and an earlier behavior's pattern matches it once case is ignored (/IMG/x.png against /img/*), the middleware sends the request to the origin CloudFront would use instead of handing it to vercel.json.",
    ],
  };
}

function buildRollout(a: {
  dist: Distribution;
  rewrites: RewriteEntry[];
  firewall: FirewallSpec[];
  snippets: Snippet[];
  hostnames: string[];
  decisions: number;
  retired: string[];
  middleware?: MiddlewarePlan;
}): RolloutStep[] {
  const steps: RolloutStep[] = [];
  steps.push({
    title: "Deploy a Preview",
    detail:
      "Create the Vercel project from the repo and deploy the generated vercel.json as a Preview. Add the production domain only at cutover.",
    capabilityIds: ["rewrite.domain-on-project", "migration.incremental"],
  });
  if (a.rewrites.length) {
    const first = a.rewrites[0].source.replace(/:path\*/, "example");
    steps.push({
      title: "Compare every proxied path against production",
      detail: `For each rewrite, request the same path on the Preview and on today's CloudFront hostname and compare status, key response headers and a body hash. Start with: curl -sI https://<preview>${first}`,
      capabilityIds: ["rewrite.external-origin"],
    });
  }
  if (a.middleware) {
    const fns = a.middleware.functions.map((f) => `"${f}"`).join(", ");
    steps.push({
      title: "Check the middleware against CloudFront",
      detail: `Deploy middleware.js and package.json with the Preview. Request the paths ${fns} handles on both the Preview and CloudFront, including paths it redirects and paths it should leave alone, and compare status codes and Location headers. The middleware runs the code CloudFront has published (LIVE), so publish a change there before generating again.`,
      capabilityIds: ["middleware.routing"],
    });
  }
  if (a.snippets.length) {
    steps.push({
      title: "Make origins accept Vercel",
      detail:
        "Store the origin header value(s) as Vercel environment variables. Let the origin accept both the old (CloudFront) and new (Vercel) caller until cutover, then drop the old one.",
      capabilityIds: ["rewrite.origin-secret", "private.dynamic-ips"],
    });
  }
  if (a.firewall.length) {
    steps.push({
      title: "Create Firewall rules in Log mode",
      detail:
        "Create each rule with action Log, watch matching traffic (including from a network that should be blocked), and switch to Deny only when it matches expectations.",
      capabilityIds: ["firewall.custom-rules", "firewall.log-before-deny"],
    });
  }
  if (a.hostnames.length) {
    steps.push({
      title: "Stand up dedicated hostnames for what stays",
      detail: `Create ${a.hostnames.join(", ")} pointing at CloudFront, with certificates, before any redirect goes live.`,
      capabilityIds: ["aws.migration-guide"],
    });
  }
  if (a.decisions > 0) {
    steps.push({
      title: "Close the open decisions",
      detail: `${a.decisions} row(s) still need a person to choose an option. Cutover waits for them.`,
      capabilityIds: ["migration.incremental"],
    });
  }
  if (a.dist.aliases.length) {
    steps.push({
      title: "Lower DNS TTL, then cut over one hostname",
      detail: `Lower the record TTL a day or two ahead. Move ${a.dist.aliases[0]} first. Rollback is pointing the record back at CloudFront, which stays untouched.`,
      capabilityIds: ["aws.migration-guide", "migration.incremental"],
    });
  } else {
    // A cloudfront.net name belongs to AWS: no DNS change can send its visitors to Vercel.
    steps.push({
      title: "Move visitors to the new address",
      detail: `There is no DNS record to cut over: visitors use ${cloudfrontName(a.dist, "the distribution's cloudfront.net name")}, which only CloudFront can answer. Publish the domain on the Vercel project in place of the old address. To keep old links working, a CloudFront Function on the distribution can redirect them to the new domain. Rollback is publishing the old address again; the distribution stays untouched.`,
      capabilityIds: ["aws.migration-guide", "migration.incremental"],
    });
  }
  steps.push({
    title: "Watch, then retire",
    detail: `Compare error rates and latency for a few days. Then retire what no longer serves traffic${a.retired.length ? ` (origins: ${a.retired.join(", ")})` : ""}. Keep the WAF ACL on any hostname still served by CloudFront.`,
    capabilityIds: ["aws.migration-guide"],
  });
  return steps;
}

