import { normalizeDistribution } from "../cloudfront/normalize";
import type { Distribution, ResolvedCachePolicy, ResolvedFunctions, ResolvedResponseHeadersPolicies } from "../cloudfront/types";
import { buildPlan } from "./generate";
import { checkInvariants } from "./invariants";
import { hashString } from "./patterns";
import { analyzeBehaviors } from "./rules";
import type {
  Assessment,
  ModelPick,
  OptionId,
  PresetId,
  Row,
  Snapshot,
  Verdict,
  VerdictSource,
} from "./types";
import { PRESET_IDS } from "./types";
import { clean, rulesVerdict, validatePicks } from "./verdicts";

/** The model-facing half of the pipeline, injected so the engine stays testable and model-agnostic. */
export interface Picker {
  modelId: string;
  pick(args: { rows: Row[]; note: string; constraints: PresetId[] }): Promise<PickerOutcome>;
}

export interface PickerOutcome {
  verdicts: Verdict[];
  /** Rows whose picks were rejected after the repair attempt; the pipeline falls back to the rules. */
  failed: { rowId: string; problem: string }[];
  attempts: number;
}

/** Thrown by a picker when the model cannot be reached at all (auth, network, timeout). */
export class ModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelUnavailableError";
  }
}

export const NOTE_MAX = 2000;

export interface AssessInput {
  config: unknown;
  note?: string;
  constraints?: PresetId[];
  /**
   * The snapshot of an earlier run. Its model picks are reused for rows whose analysis is unchanged,
   * but only when the note and the config are unchanged too, and only after re-validation.
   */
  prior?: Snapshot;
  /** Choices a person made earlier, replayed if they are still on the row's menu. */
  overrides?: Record<string, OptionId>;
  resolvedCachePolicies?: Record<string, ResolvedCachePolicy>;
  /** Response headers policies by id, as `GetResponseHeadersPolicy` returns their config. */
  resolvedResponseHeadersPolicies?: ResolvedResponseHeadersPolicies;
  /** CloudFront Function code read from AWS (live reads only), by function name. Never sent to the model. */
  resolvedFunctions?: ResolvedFunctions;
  /** Known only for live reads. */
  distributionMeta?: { id?: string; domainName?: string };
  /** Free-text constraints the classifier could not map onto a preset. Shown, never applied. */
  unmappedConstraints?: string[];
  /** Set by the caller when the model path is disabled on purpose (for example no credentials). */
  rulesOnlyReason?: string;
}

const verdictToPick = (v: Verdict): ModelPick => ({
  rowId: v.rowId,
  treatment: v.treatment,
  option: v.option ?? null,
  rationale: v.rationale,
  noteQuote: v.noteQuote ?? null,
  capabilityIds: v.capabilityIds,
  risks: v.risks,
});

/** Applies a person's earlier choice to a row, if the option is still on its menu. */
export function humanVerdict(row: Row, option: OptionId, prior?: Verdict): Verdict | null {
  const opt = row.options.find((o) => o.id === option);
  if (!opt) return null;
  return {
    rowId: row.id,
    treatment: opt.treatment,
    option: opt.id,
    // The summary stays in the text because the plan's "why" lines are built from it.
    rationale: clean(`Chosen by a person: ${opt.label}. ${opt.summary}`, 300),
    capabilityIds: prior?.capabilityIds ?? row.capabilityIds.slice(0, 3),
    risks: prior?.risks ?? row.risks.slice(0, 2).map((r) => clean(r, 160)),
    source: "human",
    because: row.because,
  };
}

const emptyCounts = (): Record<VerdictSource, number> => ({
  rules: 0,
  model: 0,
  "rules-fallback": 0,
  constraint: 0,
  human: 0,
});

export async function assess(input: AssessInput, deps: { picker?: Picker } = {}): Promise<Assessment> {
  const note = (input.note ?? "").slice(0, NOTE_MAX);
  const constraints = [...new Set(input.constraints ?? [])].filter((c): c is PresetId =>
    (PRESET_IDS as readonly string[]).includes(c),
  );

  const { dist: parsed, warnings } = normalizeDistribution(input.config, {
    resolvedCachePolicies: input.resolvedCachePolicies,
    resolvedResponseHeadersPolicies: input.resolvedResponseHeadersPolicies,
    resolvedFunctions: input.resolvedFunctions,
  });
  const dist: Distribution = {
    ...parsed,
    id: input.distributionMeta?.id ?? parsed.id,
    domainName: input.distributionMeta?.domainName ?? parsed.domainName,
  };
  const noteHash = hashString(note);
  const configHash = hashString(JSON.stringify(dist));
  const rows = analyzeBehaviors(dist, constraints);

  // A prior snapshot only counts when it describes the same config and the same note.
  const prior = input.prior && input.prior.noteHash === noteHash && input.prior.configHash === configHash ? input.prior : undefined;
  const priorRowHash = new Map((prior?.rows ?? []).map((r) => [r.id, r.hash]));
  const priorVerdict = new Map((prior?.verdicts ?? []).map((v) => [v.rowId, v]));

  const base = new Map<string, Verdict>();
  const toPick: Row[] = [];

  for (const row of rows) {
    if (row.locked) {
      base.set(row.id, rulesVerdict(row, "constraint"));
      continue;
    }
    const earlier = priorVerdict.get(row.id);
    // Only model picks are worth reusing, and the client's copy is re-validated like a fresh pick.
    if (earlier && earlier.source === "model" && priorRowHash.get(row.id) === row.hash) {
      const check = validatePicks([row], [verdictToPick(earlier)], note);
      if (check.verdicts.length === 1) {
        base.set(row.id, { ...check.verdicts[0], because: row.because });
        continue;
      }
    }
    toPick.push(row);
  }

  let mode: Assessment["meta"]["mode"] = "rules-only";
  let banner: string | undefined = input.rulesOnlyReason;
  let modelId: string | undefined;

  if (toPick.length > 0 && deps.picker && !input.rulesOnlyReason) {
    try {
      const outcome = await deps.picker.pick({ rows: toPick, note, constraints });
      modelId = deps.picker.modelId;
      for (const v of outcome.verdicts) {
        // Never trust a picker blindly: it may only answer rows it was asked about.
        if (toPick.some((r) => r.id === v.rowId)) base.set(v.rowId, v);
      }
      for (const f of outcome.failed) {
        const row = toPick.find((r) => r.id === f.rowId);
        if (row) base.set(row.id, rulesVerdict(row, "rules-fallback"));
      }
      const answered = toPick.filter((r) => base.has(r.id)).length;
      mode = outcome.failed.length || answered < toPick.length ? "partial" : "model";
      if (outcome.failed.length) {
        banner = `The model's picks for ${outcome.failed.length} row(s) failed validation after a retry; those rows use the rules default.`;
      }
    } catch (e) {
      mode = "rules-only";
      banner =
        e instanceof ModelUnavailableError
          ? `Model unavailable (${e.message}). Showing the rules-only result.`
          : "Model call failed. Showing the rules-only result.";
    }
  } else if (toPick.length === 0) {
    // Nothing needed a model: everything was locked or reused.
    const usedModel = [...base.values()].some((v) => v.source === "model");
    mode = usedModel ? "model" : "rules-only";
  } else if (!banner) {
    banner = "No model configured in this environment. Showing the rules-only result.";
  }

  for (const row of toPick) {
    if (!base.has(row.id)) base.set(row.id, rulesVerdict(row, "rules"));
  }
  if (mode === "partial" && !banner) {
    banner = "Some rows were not answered by the model and use the rules default.";
  }

  // Verdicts before any human choice: this is what the next run may reuse and what "revert" returns to.
  const baseOrdered = rows.map((r) => base.get(r.id) as Verdict);

  // Replay human choices that are still valid; report the ones a new constraint invalidated.
  const final = new Map(base);
  for (const [rowId, option] of Object.entries(input.overrides ?? {})) {
    const row = rows.find((r) => r.id === rowId);
    if (!row) continue;
    const v = humanVerdict(row, option, base.get(rowId));
    if (v) final.set(rowId, v);
    else warnings.push(`Your earlier choice for ${row.pattern} is no longer available under the current constraints, so the row reverted.`);
  }

  const ordered = rows.map((r) => final.get(r.id) as Verdict);
  const plan = buildPlan(dist, rows, ordered);
  const invariants = checkInvariants({
    dist,
    rows,
    verdicts: ordered,
    plan,
    note,
    constraints,
    previous: prior,
  });

  const counts = emptyCounts();
  for (const v of ordered) counts[v.source] += 1;

  const snapshot: Snapshot = {
    noteHash,
    configHash,
    constraints,
    rows: rows.map((r) => ({ id: r.id, hash: r.hash })),
    verdicts: baseOrdered,
  };

  return {
    dist,
    rows,
    verdicts: ordered,
    plan,
    invariants,
    constraints,
    note,
    meta: {
      mode,
      modelId,
      banner,
      counts,
      warnings,
      unmappedConstraints: (input.unmappedConstraints ?? []).map((t) => clean(t, 200)).slice(0, 5),
      snapshot,
    },
  };
}

/** Re-runs only the pure stages after a human override (used in the browser, no network). */
export function applyHumanChoice(a: Assessment, rowId: string, option: OptionId | null): Assessment {
  const rows = a.rows;
  const row = rows.find((r) => r.id === rowId);
  if (!row) return a;
  const verdicts = a.verdicts.map((v) => {
    if (v.rowId !== rowId) return v;
    if (option === null) {
      return a.meta.snapshot.verdicts.find((x) => x.rowId === rowId) ?? rulesVerdict(row, "rules");
    }
    return humanVerdict(row, option, v) ?? v;
  });
  const plan = buildPlan(a.dist, rows, verdicts);
  const invariants = checkInvariants({
    dist: a.dist,
    rows,
    verdicts,
    plan,
    note: a.note,
    constraints: a.constraints,
  });
  const counts = emptyCounts();
  for (const v of verdicts) counts[v.source] += 1;
  return { ...a, verdicts, plan, invariants, meta: { ...a.meta, counts } };
}
