import type { Distribution, OriginKind } from "../cloudfront/types";

/**
 * What happens to one CloudFront behavior when the site moves to Vercel.
 *  moves   – the content/logic is served by the Vercel project itself
 *  proxied – Vercel's CDN is the front door and rewrites the path back to the AWS origin
 *  stays   – served from CloudFront/AWS, typically on its own hostname
 *  decide  – a person must choose; the tool lists options and a suggestion
 */
export const TREATMENTS = ["moves", "proxied", "stays", "decide"] as const;
export type Treatment = (typeof TREATMENTS)[number];

export const OPTION_IDS = [
  "via-cloudfront-host",
  "dedicated-hostname",
  "move-to-repo-or-blob",
  "direct-rewrite",
  "proxy-via-rewrite",
  "move-app-to-vercel",
  "keep-in-aws",
  "recreate-as-firewall-rule",
  "recreate-in-app",
  "private-connectivity",
  "expose-with-secret-header",
] as const;
export type OptionId = (typeof OPTION_IDS)[number];

export interface OptionDef {
  id: OptionId;
  label: string;
  /** Treatment the row takes if a person picks this option. */
  treatment: Treatment;
  summary: string;
  tradeoff: string;
}

/** Constraint presets with deterministic effects (a curveball maps onto these). */
export const PRESET_IDS = [
  "no-public-origin",
  "keep-edge-logic-in-aws",
  "keep-s3-content-in-aws",
] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export const PRESETS: Record<PresetId, { label: string; description: string }> = {
  "no-public-origin": {
    label: "Origins must not be reachable from the public internet",
    description:
      "Rows that Vercel would have to proxy to a public endpoint can no longer be proxied; they become a decision.",
  },
  "keep-edge-logic-in-aws": {
    label: "Edge logic (CloudFront Functions / Lambda@Edge) stays in AWS",
    description: "Rows with an edge function are fixed to stay on CloudFront.",
  },
  "keep-s3-content-in-aws": {
    label: "S3-hosted content stays in AWS",
    description: "Rows served from an S3 origin are fixed to stay on CloudFront.",
  },
};

export interface Row {
  /** Behavior id: `default` or `b<index>`. */
  id: string;
  pattern: string;
  originId: string;
  originKind: OriginKind;
  /** Plain-language facts the rules used. Shown to the model and the user. */
  facts: string[];
  /** Treatments an automatic pick may choose. `decide` is always allowed. */
  allowed: Treatment[];
  ruleDefault: Treatment;
  suggestedOption?: OptionId;
  /** Menu a person can choose from; each option names the treatment it implies. */
  options: OptionDef[];
  risks: string[];
  capabilityIds: string[];
  flags: string[];
  /** Constraint fixed this row; no model pick needed. */
  locked?: { treatment: Treatment; option?: OptionId };
  /** Constraints that changed this row's analysis. */
  because: PresetId[];
  /** Hash of everything the rules decided; used to reuse earlier picks. */
  hash: string;
}

/** Model output for one row (after schema validation). */
export interface ModelPick {
  rowId: string;
  treatment: Treatment;
  option: OptionId | null;
  rationale: string;
  /** Verbatim snippet of the context note the pick relies on; required to deviate from the rules. */
  noteQuote: string | null;
  capabilityIds: string[];
  risks: string[];
}

export type VerdictSource = "rules" | "model" | "rules-fallback" | "constraint" | "human";

export interface Verdict {
  rowId: string;
  treatment: Treatment;
  option?: OptionId;
  rationale: string;
  noteQuote?: string;
  capabilityIds: string[];
  risks: string[];
  source: VerdictSource;
  /** Constraint ids that explain a change to this row. */
  because: PresetId[];
}

export interface FirewallSpec {
  id: string;
  title: string;
  conditions: string[];
  rollout: string[];
  notes: string[];
}

export interface Snippet {
  title: string;
  language: "json";
  body: string;
  note: string;
}

export interface RolloutStep {
  title: string;
  detail: string;
  capabilityIds: string[];
}

export interface StayItem {
  rowId: string;
  pattern: string;
  origin: string;
  why: string;
  hostname?: string;
}

export interface MoveItem {
  rowId: string;
  pattern: string;
  origin: string;
  work: string;
}

export interface DecisionItem {
  rowId: string;
  pattern: string;
  suggested?: OptionId;
  options: OptionDef[];
}

export interface TtlItem {
  rowId: string;
  pattern: string;
  note: string;
  flagged: boolean;
}

export interface ControlItem {
  id: "waf" | "geo" | "errors" | "aliases";
  title: string;
  where: "firewall" | "todo" | "dns";
  detail: string;
}

/** Vercel middleware that runs the distribution's viewer-request CloudFront Functions unchanged. */
export interface MiddlewarePlan {
  /** Files for the root of the Vercel project: middleware.js and package.json. */
  files: { path: string; content: string }[];
  /** The paths whose function runs in the middleware, in CloudFront's order. */
  patterns: string[];
  /** The functions it runs. */
  functions: string[];
  notes: string[];
}

export interface Plan {
  vercelJson: Record<string, unknown>;
  vercelJsonText: string;
  /** Only when a viewer-request CloudFront Function is carried over. */
  middleware?: MiddlewarePlan;
  firewall: FirewallSpec[];
  snippets: Snippet[];
  stays: StayItem[];
  moves: MoveItem[];
  decisions: DecisionItem[];
  retiredOrigins: string[];
  ttl: TtlItem[];
  controls: ControlItem[];
  todos: string[];
  notes: string[];
  risks: string[];
  rollout: RolloutStep[];
  counts: Record<Treatment, number>;
}

export interface InvariantResult {
  id: string;
  title: string;
  ok: boolean;
  detail?: string;
}

/**
 * What a client echoes back on the next run. The server reuses a model pick only when the row's
 * analysis hash, the context note and the config are all unchanged, and re-validates it first.
 * Verdicts here are the ones before any human override.
 */
export interface Snapshot {
  noteHash: string;
  configHash: string;
  constraints: PresetId[];
  rows: { id: string; hash: string }[];
  verdicts: Verdict[];
}

export interface AssessMeta {
  mode: "model" | "rules-only" | "partial";
  modelId?: string;
  banner?: string;
  counts: Record<VerdictSource, number>;
  warnings: string[];
  unmappedConstraints: string[];
  /** Echo this back as `prior` on the next run to keep unaffected rows stable. */
  snapshot: Snapshot;
}

export interface Assessment {
  dist: Distribution;
  rows: Row[];
  verdicts: Verdict[];
  plan: Plan;
  invariants: InvariantResult[];
  constraints: PresetId[];
  note: string;
  meta: AssessMeta;
}
