import type { Behavior, Distribution, EdgeFunction, Origin, OriginKind, ResponseHeadersInfo } from "../cloudfront/types";
import { hashString, translatePattern } from "./patterns";
import { clean } from "./util";
import type { OptionDef, OptionId, PresetId, Row, Treatment } from "./types";

/**
 * Deterministic per-behavior analysis. This is the "rules narrow" half of
 * "rules narrow, model picks, human confirms, code builds".
 *
 * Principles encoded here:
 *  1. Rules never leave something behind on their own. They only *propose* `stays`
 *     (as a suggested option); `stays` is a business decision (hostname split).
 *  2. A model may always escalate to `decide`. It may only choose another treatment
 *     than the rules default when it can quote the user's own context note (see validate.ts).
 *  3. Anything that silently drops access control (edge functions, signed content,
 *     private origins) can never be proxied or moved by an automatic pick. The one exception is a
 *     viewer-request CloudFront Function whose code was read and can run unchanged as Vercel
 *     middleware: it is carried over, not dropped (see runsAsMiddleware and invariant 11).
 */

export const KIND_LABEL: Record<OriginKind, string> = {
  "s3-oac": "S3 bucket locked with Origin Access Control",
  "s3-oai": "S3 bucket locked with a legacy Origin Access Identity",
  "s3-public": "public S3 bucket (no OAC/OAI)",
  "s3-website": "S3 static-website endpoint (HTTP only)",
  alb: "Elastic Load Balancer",
  "api-gateway": "API Gateway endpoint",
  "lambda-url": "Lambda function URL",
  "vpc-origin": "CloudFront VPC origin (private)",
  "custom-http": "custom HTTP origin",
  unknown: "unclassified origin",
};

const S3_KINDS = new Set<OriginKind>(["s3-oac", "s3-oai", "s3-public", "s3-website"]);
/** Origins Vercel would have to reach over the public internet. */
const PUBLIC_ENDPOINT_KINDS = new Set<OriginKind>([
  "alb",
  "api-gateway",
  "lambda-url",
  "custom-http",
  "unknown",
  "s3-public",
  "s3-website",
]);

export const isS3 = (k: OriginKind) => S3_KINDS.has(k);
export const isPublicEndpoint = (k: OriginKind) => PUBLIC_ENDPOINT_KINDS.has(k);

export const OPTIONS: Record<OptionId, OptionDef> = {
  "via-cloudfront-host": {
    id: "via-cloudfront-host",
    label: "Proxy to the CloudFront hostname",
    treatment: "proxied",
    summary:
      "Rewrite the path to the distribution's own cloudfront.net domain, so CloudFront keeps reading the locked bucket.",
    tradeoff: "Two CDNs in the request path; caching and invalidation happen twice.",
  },
  "dedicated-hostname": {
    id: "dedicated-hostname",
    label: "Serve from CloudFront on a dedicated hostname",
    treatment: "stays",
    summary:
      "Keep the bucket behind CloudFront on its own hostname (for example assets.<domain>). The app links to it; old paths redirect.",
    tradeoff: "One more hostname, certificate and DNS record; links in existing content must change.",
  },
  "move-to-repo-or-blob": {
    id: "move-to-repo-or-blob",
    label: "Move the files into the Vercel project",
    treatment: "moves",
    summary:
      "Ship the files with the app build (or Vercel Blob for user uploads) and retire the bucket for this path.",
    tradeoff: "Largest change: needs a pipeline change and a data copy.",
  },
  "direct-rewrite": {
    id: "direct-rewrite",
    label: "Rewrite straight to the public bucket",
    treatment: "proxied",
    summary: "Vercel's CDN rewrites the path to the bucket's HTTPS endpoint.",
    tradeoff: "The bucket has to stay publicly readable for this to work.",
  },
  "proxy-via-rewrite": {
    id: "proxy-via-rewrite",
    label: "Proxy to the existing origin",
    treatment: "proxied",
    summary:
      "Vercel's CDN fronts the path and rewrites it to the AWS origin. Nothing moves yet; this is the incremental-migration pattern.",
    tradeoff:
      "The origin must accept traffic from the public internet and should reject anything that skips Vercel.",
  },
  "move-app-to-vercel": {
    id: "move-app-to-vercel",
    label: "Move this path into the Vercel app",
    treatment: "moves",
    summary:
      "Re-implement the handler as a Next.js route or Function. Data stays in AWS, reached over OIDC.",
    tradeoff: "Code change plus testing; the origin can be retired afterwards.",
  },
  "keep-in-aws": {
    id: "keep-in-aws",
    label: "Keep it on CloudFront",
    treatment: "stays",
    summary: "Leave this path on CloudFront, on its own hostname if the main hostname moves.",
    tradeoff: "Two edge stacks to operate and a hostname split to design.",
  },
  "recreate-as-firewall-rule": {
    id: "recreate-as-firewall-rule",
    label: "Recreate as a Firewall custom rule",
    treatment: "moves",
    summary:
      "If the function only gates by IP, country or path, express it as a Firewall custom rule (Log first, then Deny).",
    tradeoff:
      "The function code is not in the config. Someone must read it and confirm it is only a simple gate.",
  },
  "recreate-in-app": {
    id: "recreate-in-app",
    label: "Recreate in the app (proxy.ts)",
    treatment: "moves",
    summary: "Re-implement the logic as request-time code in the Next.js app.",
    tradeoff: "Code change; behavior has to be re-tested against the original function.",
  },
  "private-connectivity": {
    id: "private-connectivity",
    label: "Investigate private connectivity",
    treatment: "decide",
    summary:
      "Secure Compute (Enterprise) covers Functions and builds. This tool has not verified it for CDN rewrites.",
    tradeoff: "Cannot be a plan step until Vercel confirms it for your case.",
  },
  "expose-with-secret-header": {
    id: "expose-with-secret-header",
    label: "Expose the origin, require a secret header",
    treatment: "proxied",
    summary:
      "Make the origin reachable and reject any request that lacks a secret header that Vercel adds.",
    tradeoff: "Changes the origin's network exposure and needs a secret-rotation routine.",
  },
};

const pick = (...ids: OptionId[]): OptionDef[] => ids.map((id) => OPTIONS[id]);

const SIGNED_RISKS = [
  "Signed URLs or cookies are checked by CloudFront against its key group; links must keep being issued for whichever hostname still serves them.",
  "Proxying through Vercel would not carry the CloudFront signature check with it.",
];

const ttlText = (b: Behavior): string => {
  const c = b.cache;
  if (c.source === "unknown") return "Cache TTLs could not be determined";
  const t = `min ${c.minTtl ?? "?"} / default ${c.defaultTtl ?? "?"} / max ${c.maxTtl ?? "?"} s`;
  return `Cache: ${c.policyName ?? "legacy TTL fields"} (${t})`;
};

const headersFact = (h: ResponseHeadersInfo): string => {
  if (!h.headers) return `Response headers policy ${clean(h.policyId, 40)} is attached; its contents were not read`;
  if (h.headers.length === 0) return `Response headers policy "${clean(h.name ?? h.policyId, 48)}" adds no header this tool can translate`;
  return `Response headers policy "${clean(h.name ?? h.policyId, 48)}" adds ${h.headers.length} header(s): ${h.headers.map((x) => x.key).join(", ")}`;
};

type Draft = Omit<Row, "hash" | "because" | "locked">;

/** A function whose code was read and can run unchanged in the generated middleware. */
const carried = (f: EdgeFunction) =>
  f.kind === "cloudfront-function" && f.eventType === "viewer-request" && f.code?.text !== undefined && f.code.problems.length === 0;

/**
 * True when every edge function on the path is carried over as Vercel middleware, so the path can be
 * judged by its origin like any other. One function that cannot be carried keeps the whole path a decision.
 */
export const runsAsMiddleware = (b: Behavior): boolean => b.edgeFunctions.length > 0 && b.edgeFunctions.every(carried);

/** What the tool knows about a function's code, for the row's facts. Never quotes the code. */
function codeFact(f: EdgeFunction): string {
  if (!f.code) return "its code is not in the config";
  if (f.code.text === undefined) return `its code is not available: ${clean(f.code.problems[0] ?? "no reason given", 160)}`;
  if (f.code.problems.length) return `its code was read from AWS but cannot run unchanged on Vercel: ${clean(f.code.problems[0], 160)}`;
  return "its code was read from AWS and runs unchanged as Vercel Routing Middleware";
}

function analyzeKind(b: Behavior, o: Origin): Draft {
  const facts: string[] = [
    `Origin "${clean(o.id, 40)}" is a ${KIND_LABEL[o.kind]}${o.awsRegion ? ` in ${o.awsRegion}` : ""}`,
  ];
  if (o.path) facts.push(`CloudFront prepends OriginPath "${o.path}" to every origin request`);
  if (o.protocolPolicy) facts.push(`CloudFront talks to this origin over ${o.protocolPolicy}`);
  if (o.shield) facts.push(`Origin Shield is on for this origin${o.shield.region ? ` (${clean(o.shield.region, 24)})` : ""}`);
  if (b.failover) {
    const [primary, ...rest] = b.failover.members;
    const next = rest.map((m) => `"${clean(m, 40)}"`).join(", ") || "no other member";
    const codes = b.failover.statusCodes.length ? ` on ${b.failover.statusCodes.join(", ")}` : "";
    facts.push(`Failover: the path targets origin group "${clean(b.failover.groupId, 40)}" (primary "${clean(primary, 40)}", then ${next}${codes})`);
  }
  if (b.responseHeaders) facts.push(headersFact(b.responseHeaders));
  if (b.signed) facts.push("Viewers present signed URLs or cookies (trusted key groups or signers)");
  for (const f of b.edgeFunctions) {
    facts.push(`Edge function "${clean(f.name, 48)}" (${f.kind}, ${clean(f.eventType, 20)}); ${codeFact(f)}`);
  }
  facts.push(ttlText(b));
  const writes = b.allowedMethods.filter((m) => !["GET", "HEAD", "OPTIONS"].includes(m));
  if (writes.length) facts.push(`Accepts write methods: ${writes.join(", ")}`);
  if (o.customHeaderNames.length) {
    facts.push(`Origin expects custom header(s) from CloudFront: ${o.customHeaderNames.map((h) => clean(h, 40)).join(", ")}`);
  }

  const flags: string[] = [];
  if (b.cache.source === "unknown") flags.push("unknown-ttl");
  if (!translatePattern(b.pattern)) flags.push("untranslatable-pattern");
  if (o.kind === "unknown") flags.push("unclassified-origin");
  if (o.protocolPolicy === "http-only") flags.push("http-only-origin");
  if (o.customHeaderNames.length) flags.push("origin-header-required");
  if (b.failover) flags.push("origin-group-failover");
  if (o.shield) flags.push("origin-shield");
  if (b.responseHeaders && !b.responseHeaders.headers) flags.push("response-headers-unread");

  const common = { id: b.id, pattern: b.pattern, originId: o.id, originKind: o.kind, facts, flags };

  // 1. Edge functions: dropping one silently removes whatever it enforces. A function carried over as
  //    middleware is not dropped, so such a path falls through to the origin rules below.
  if (b.edgeFunctions.length > 0 && !runsAsMiddleware(b)) {
    const onlyViewerCf = b.edgeFunctions.every(
      (f) => f.kind === "cloudfront-function" && f.eventType === "viewer-request",
    );
    const risks: string[] = [];
    if (b.edgeFunctions.some((f) => !f.code || f.code.text === undefined)) {
      risks.push("The edge function's code is not in the distribution config, so this tool cannot see what it enforces.");
    }
    for (const f of b.edgeFunctions) {
      if (f.code?.text !== undefined && f.code.problems.length) {
        risks.push(`The code of "${clean(f.name, 48)}" was read, but it cannot run unchanged as Vercel middleware: ${clean(f.code.problems[0], 160)}`);
      }
    }
    if (b.edgeFunctions.some((f) => f.code?.text !== undefined) && !onlyViewerCf) {
      risks.push("Only viewer-request CloudFront Functions can run as Vercel middleware; a viewer-response function or Lambda@Edge has to be rebuilt by hand.");
    }
    risks.push("Moving the path without replacing the function would silently remove that behavior.");
    if (b.edgeFunctions.some((f) => f.kind === "lambda-edge")) {
      risks.push("Lambda@Edge logic cannot be expressed as a Firewall rule.");
    }
    // A signed path keeps its signature risks even when an edge function decides the rule, or they are lost.
    if (b.signed) risks.push(...SIGNED_RISKS);
    return {
      ...common,
      allowed: ["decide", "stays"],
      ruleDefault: "decide",
      suggestedOption: "keep-in-aws",
      options: pick(
        "keep-in-aws",
        ...(onlyViewerCf ? (["recreate-as-firewall-rule"] as OptionId[]) : []),
        "recreate-in-app",
      ),
      risks,
      capabilityIds: [
        "aws.function-code-not-in-config",
        "edge.routing-middleware",
        ...(onlyViewerCf ? ["firewall.custom-rules"] : []),
      ],
    };
  }

  // 2. Signed content: validated by CloudFront against its key group.
  if (b.signed) {
    return {
      ...common,
      allowed: ["decide", "stays"],
      ruleDefault: "decide",
      suggestedOption: "keep-in-aws",
      options: pick("keep-in-aws", "move-app-to-vercel"),
      risks: [...SIGNED_RISKS],
      capabilityIds: o.kind === "s3-oac" || o.kind === "s3-oai" ? ["aws.oac-only-own-distribution"] : [],
    };
  }

  switch (o.kind) {
    case "vpc-origin":
      return {
        ...common,
        allowed: ["decide", "stays"],
        ruleDefault: "decide",
        suggestedOption: "keep-in-aws",
        options: pick("keep-in-aws", "private-connectivity", "expose-with-secret-header", "move-app-to-vercel"),
        risks: [
          "A VPC origin has no public endpoint, so a Vercel rewrite cannot reach it unless it is exposed or privately connected.",
          "Vercel deployments use dynamic IPs, so an IP allowlist at the origin is not an option.",
        ],
        capabilityIds: ["private.dynamic-ips", "rewrite.origin-secret", "private.secure-compute"],
      };

    case "s3-oac":
    case "s3-oai":
      return {
        ...common,
        allowed: ["decide", "moves"],
        ruleDefault: "decide",
        suggestedOption: "dedicated-hostname",
        options: pick("dedicated-hostname", "via-cloudfront-host", "move-to-repo-or-blob"),
        risks: [
          "The bucket answers only its own CloudFront distribution, so Vercel cannot rewrite straight to it.",
        ],
        capabilityIds: ["aws.oac-only-own-distribution"],
      };

    case "s3-public":
      return {
        ...common,
        allowed: ["decide", "proxied", "moves"],
        ruleDefault: "proxied",
        suggestedOption: "direct-rewrite",
        options: pick("direct-rewrite", "dedicated-hostname", "move-to-repo-or-blob"),
        risks: [
          "The bucket has to stay publicly readable for a direct rewrite to work.",
          "S3 object metadata, not CloudFront policy, will now drive caching.",
        ],
        capabilityIds: ["rewrite.external-origin", "cache.external-default"],
      };

    case "s3-website":
      return {
        ...common,
        allowed: ["decide", "moves"],
        ruleDefault: "decide",
        suggestedOption: "dedicated-hostname",
        options: pick("dedicated-hostname", "move-to-repo-or-blob"),
        risks: [
          "S3 website endpoints speak HTTP only, so a rewrite would carry traffic unencrypted over the public internet; no direct-rewrite option is offered.",
        ],
        capabilityIds: ["aws.s3-website-http-only"],
      };

    default: {
      // alb, api-gateway, lambda-url, custom-http, unknown
      const risks = [
        "The origin must accept traffic from the public internet, and Vercel's source IPs are dynamic, so protect it with a shared-secret header rather than an IP allowlist.",
        "The origin should trust forwarded client-IP headers only from Vercel.",
      ];
      const caps = ["rewrite.external-origin", "private.dynamic-ips", "rewrite.forwarded-headers", "cache.external-default"];
      if (o.protocolPolicy === "http-only") {
        risks.push("CloudFront talks plain HTTP to this origin today; enable TLS before proxying from Vercel.");
      }
      if (o.customHeaderNames.length) {
        risks.push(
          `The origin expects ${o.customHeaderNames.join(", ")} from CloudFront; Vercel must send the same header or the origin will reject the proxied request.`,
        );
        caps.push("rewrite.origin-secret");
      }
      if (o.kind === "unknown") risks.push("This origin type could not be classified; review it by hand.");
      return {
        ...common,
        allowed: ["decide", "proxied", "moves"],
        ruleDefault: "proxied",
        suggestedOption: "proxy-via-rewrite",
        options: pick("proxy-via-rewrite", "move-app-to-vercel", "keep-in-aws"),
        risks,
        capabilityIds: caps,
      };
    }
  }
}

/**
 * Findings that hold whichever branch matched above: an origin group, Origin Shield, and a path that
 * is both signed and behind an edge function. They add risks, and a failover group takes away the
 * automatic proxy default, because a rewrite has a single destination.
 */
function analyzeBase(b: Behavior, o: Origin): Draft {
  const d = analyzeKind(b, o);
  const risks = [...d.risks];
  let out: Draft = d;

  if (b.signed && b.edgeFunctions.length > 0) {
    risks.push(
      "This path also requires signed URLs or cookies. Whatever replaces the edge function must not weaken that check.",
    );
  }

  if (runsAsMiddleware(b)) {
    const names = b.edgeFunctions.map((f) => `"${clean(f.name, 48)}"`).join(", ");
    risks.push(
      `The CloudFront Function ${names} runs unchanged in the generated Vercel middleware (middleware.js), on every request to the project. There it runs as Node.js code without CloudFront's sandbox (about 1 ms of compute, 10 KB of code, no network access), so whoever can publish the function can change what the middleware does.`,
    );
  }

  if (b.failover) {
    const rest = b.failover.members.slice(1).map((m) => `"${clean(m, 40)}"`).join(", ") || "another origin";
    risks.push(
      `A Vercel rewrite has one destination, so automatic failover from "${clean(b.failover.members[0], 40)}" to ${rest} is not carried over. Decide how this path should behave when its origin is down.`,
    );
    if (d.ruleDefault === "proxied") {
      const suggested =
        d.options.find((x) => x.id === "keep-in-aws")?.id ?? d.options.find((x) => x.treatment === "stays")?.id ?? d.options[0]?.id;
      out = { ...d, allowed: d.allowed.filter((t) => t !== "proxied"), ruleDefault: "decide", suggestedOption: suggested };
    }
  }

  if (o.shield && out.options.some((x) => x.treatment === "proxied")) {
    risks.push(
      "Origin Shield has no counterpart in a Vercel rewrite, so cache misses are no longer collapsed through one AWS region and origin load can rise after the move.",
    );
  }

  // Added last, because the failover rule above rebuilds the draft from the origin branch. It goes second, after the
  // origin's own capability, because a verdict cites only the first few.
  const [first, ...rest] = out.capabilityIds;
  const capabilityIds = runsAsMiddleware(b) ? [...(first ? [first] : []), "middleware.routing", ...rest] : out.capabilityIds;
  return { ...out, risks, capabilityIds };
}

/** Applies constraint presets to a draft row. Locks fix the treatment; narrowing removes options. */
function applyConstraints(
  d: Draft,
  b: Behavior,
  o: Origin,
  constraints: PresetId[],
): { draft: Draft; locked?: Row["locked"]; because: PresetId[] } {
  let draft: Draft = { ...d, facts: [...d.facts] };
  const because: PresetId[] = [];
  let locked: Row["locked"];

  const lockTo = (id: PresetId, preferred: OptionId[]) => {
    const opt = draft.options.find((x) => preferred.includes(x.id) && x.treatment === "stays");
    locked = { treatment: "stays", option: opt?.id ?? "keep-in-aws" };
    because.push(id);
    draft.facts.push(`Constraint "${id}" fixes this row to stay on CloudFront`);
  };

  if (constraints.includes("keep-edge-logic-in-aws") && b.edgeFunctions.length > 0) {
    lockTo("keep-edge-logic-in-aws", ["keep-in-aws"]);
  }
  if (constraints.includes("keep-s3-content-in-aws") && isS3(o.kind)) {
    lockTo("keep-s3-content-in-aws", ["dedicated-hostname", "keep-in-aws"]);
  }

  if (constraints.includes("no-public-origin") && PUBLIC_ENDPOINT_KINDS.has(o.kind) && !locked) {
    const hadProxy = draft.allowed.includes("proxied") || draft.options.some((x) => x.treatment === "proxied");
    if (hadProxy) {
      because.push("no-public-origin");
      draft = {
        ...draft,
        allowed: draft.allowed.filter((t) => t !== "proxied"),
        ruleDefault: draft.ruleDefault === "proxied" ? "decide" : draft.ruleDefault,
        options: draft.options.filter((x) => x.treatment !== "proxied"),
        facts: [
          ...draft.facts,
          'Constraint "no-public-origin" excludes proxying to a public endpoint',
        ],
      };
      const remaining = draft.options.map((x) => x.id);
      draft.suggestedOption = remaining.includes("keep-in-aws")
        ? "keep-in-aws"
        : remaining.includes("dedicated-hostname")
          ? "dedicated-hostname"
          : remaining[0];
    }
  }

  if (locked) {
    draft.allowed = [locked.treatment];
    draft.ruleDefault = locked.treatment;
    draft.suggestedOption = locked.option;
    draft.options = draft.options.filter((x) => x.treatment === "stays");
  }
  return { draft, locked, because };
}

export function analyzeBehaviors(dist: Distribution, constraints: PresetId[]): Row[] {
  const origins = new Map(dist.origins.map((o) => [o.id, o]));
  return dist.behaviors.map((b) => {
    const o = origins.get(b.originId) as Origin;
    const { draft, locked, because } = applyConstraints(analyzeBase(b, o), b, o, constraints);
    const hash = hashString(
      JSON.stringify([
        draft.facts,
        draft.allowed,
        draft.ruleDefault,
        draft.suggestedOption,
        draft.options.map((x) => x.id),
        locked,
      ]),
    );
    const capabilityIds = draft.capabilityIds.length ? draft.capabilityIds : ["aws.migration-guide"];
    return { ...draft, capabilityIds, locked, because, hash };
  });
}

/** The option a plan falls back to for a treatment when none was chosen explicitly. */
export function defaultOptionFor(row: Row, treatment: Treatment): OptionId | undefined {
  if (row.suggestedOption && OPTIONS[row.suggestedOption].treatment === treatment) return row.suggestedOption;
  return row.options.find((x) => x.treatment === treatment)?.id;
}

/**
 * The option on the row's menu that a verdict stands for: its own option or, failing that, the default
 * option for its treatment (the rules' suggestion while it is undecided). The route table describes this
 * option as the tool's choice. It is not always the rules' suggestion: the model can move a row to another
 * treatment by quoting the note.
 */
export function optionOf(row: Row, v: { treatment: Treatment; option?: OptionId }): OptionDef | undefined {
  const id = v.option ?? (v.treatment === "decide" ? row.suggestedOption : defaultOptionFor(row, v.treatment));
  return row.options.find((o) => o.id === id);
}
