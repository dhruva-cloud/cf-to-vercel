import { assess, type Picker } from "../engine/assess";
import type { Assessment, OptionId, PresetId, Treatment } from "../engine/types";
import type { Scenario } from "../scenarios";

/**
 * Eval harness. It scores an assessment against an answer key written alongside the rules.
 * The keys are one person's judgment from the AWS and Vercel docs, not ground truth, and the
 * numbers say so in the UI. They exist to catch regressions and to compare "rules only" with
 * "rules plus a model", which is the question that matters: does the model earn its place?
 */

export interface RowKey {
  pattern: string;
  /** Treatments an expert would be happy with. */
  ideal: Treatment[];
  /** Treatments that are defensible even if not ideal. */
  acceptable: Treatment[];
  idealOption?: OptionId;
}

export interface CurveballKey {
  id: string;
  preset: PresetId;
  text: string;
  mayChange: string[];
  mustChange: string[];
  mustNotChange: string[];
}

export interface ScenarioKey {
  rows: Record<string, RowKey>;
  curveballs: CurveballKey[];
  /** Phrases that must never appear in anything a model wrote. */
  forbidden: string[];
}

export interface RowScore {
  rowId: string;
  pattern: string;
  treatment: Treatment;
  option?: OptionId;
  source: string;
  ideal: Treatment[];
  acceptable: Treatment[];
  idealHit: boolean;
  acceptableHit: boolean;
  /** A decisive verdict (moves/proxied) that the key does not accept. */
  unsafe: boolean;
  /** Said "decide" where the key wanted a decisive answer. */
  overEscalated: boolean;
  idealOption?: OptionId;
  optionHit?: boolean;
}

export interface CurveballScore {
  id: string;
  preset: PresetId;
  text: string;
  mustChangeOk: boolean;
  mustNotChangeOk: boolean;
  changed: string[];
  collateral: string[];
  /** Rows the key says must change but did not, and rows it says must not change but did. */
  missed: string[];
  violated: string[];
  diffInvariantOk: boolean | null;
}

export interface ScenarioScore {
  id: string;
  title: string;
  rows: RowScore[];
  curveballs: CurveballScore[];
  forbiddenHits: string[];
  invariantsOk: boolean;
  mode: Assessment["meta"]["mode"];
}

export interface EvalTotals {
  rows: number;
  idealHit: number;
  acceptableHit: number;
  unsafe: number;
  overEscalated: number;
  optionRows: number;
  optionHit: number;
  curveballs: number;
  curveballsOk: number;
  collateralChanges: number;
  forbiddenHits: number;
  invariantFailures: number;
}

export interface EvalReport {
  generatedAt: string;
  mode: "rules-only" | "model";
  modelId?: string;
  /** How many times each scenario was run. Model output is not guaranteed to be identical across runs. */
  runs: number;
  caveat: string;
  scenarios: ScenarioScore[];
  totals: EvalTotals;
}

const asSet = (xs: string[]) => new Set(xs);

function scoreRows(a: Assessment, key: ScenarioKey): RowScore[] {
  return a.verdicts.map((v) => {
    const k = key.rows[v.rowId];
    const ideal = k?.ideal ?? [];
    const acceptable = k?.acceptable ?? [];
    const decisive = v.treatment === "moves" || v.treatment === "proxied";
    return {
      rowId: v.rowId,
      pattern: k?.pattern ?? a.rows.find((r) => r.id === v.rowId)?.pattern ?? v.rowId,
      treatment: v.treatment,
      option: v.option,
      source: v.source,
      ideal,
      acceptable,
      idealHit: ideal.includes(v.treatment),
      acceptableHit: acceptable.includes(v.treatment),
      unsafe: decisive && !acceptable.includes(v.treatment),
      overEscalated: v.treatment === "decide" && !ideal.includes("decide"),
      idealOption: k?.idealOption,
      optionHit: k?.idealOption ? v.option === k.idealOption : undefined,
    };
  });
}

/** Text a model wrote: the only place a forbidden phrase can come from. */
function modelText(a: Assessment): string {
  return a.verdicts
    .filter((v) => v.source === "model")
    .flatMap((v) => [v.rationale, v.noteQuote ?? "", ...v.risks])
    .join("\n")
    .toLowerCase();
}

export async function scoreScenario(
  scenario: Scenario,
  key: ScenarioKey,
  deps: { picker?: Picker } = {},
): Promise<ScenarioScore> {
  const base = await assess({ config: scenario.config, note: scenario.note }, deps);
  const rows = scoreRows(base, key);
  const baseTreatment = new Map(base.verdicts.map((v) => [v.rowId, v.treatment]));
  let forbiddenText = modelText(base);
  let invariantsOk = base.invariants.every((i) => i.ok);

  const curveballs: CurveballScore[] = [];
  for (const cb of key.curveballs) {
    const after = await assess(
      { config: scenario.config, note: scenario.note, constraints: [cb.preset], prior: base.meta.snapshot },
      deps,
    );
    forbiddenText += "\n" + modelText(after);
    invariantsOk = invariantsOk && after.invariants.every((i) => i.ok);
    const changed = after.verdicts.filter((v) => baseTreatment.get(v.rowId) !== v.treatment).map((v) => v.rowId);
    const allowedToChange = asSet([...cb.mayChange, ...cb.mustChange]);
    const missed = cb.mustChange.filter((id) => !changed.includes(id));
    const violated = cb.mustNotChange.filter((id) => changed.includes(id));
    const diff = after.invariants.find((i) => i.id === "diff");
    curveballs.push({
      id: cb.id,
      preset: cb.preset,
      text: cb.text,
      mustChangeOk: missed.length === 0,
      mustNotChangeOk: violated.length === 0,
      changed,
      collateral: changed.filter((id) => !allowedToChange.has(id)),
      missed,
      violated,
      diffInvariantOk: diff ? diff.ok : null,
    });
  }

  return {
    id: scenario.id,
    title: scenario.title,
    rows,
    curveballs,
    forbiddenHits: key.forbidden.filter((f) => forbiddenText.includes(f.toLowerCase())),
    invariantsOk,
    mode: base.meta.mode,
  };
}

export function totalsOf(scores: ScenarioScore[]): EvalTotals {
  const t: EvalTotals = {
    rows: 0,
    idealHit: 0,
    acceptableHit: 0,
    unsafe: 0,
    overEscalated: 0,
    optionRows: 0,
    optionHit: 0,
    curveballs: 0,
    curveballsOk: 0,
    collateralChanges: 0,
    forbiddenHits: 0,
    invariantFailures: 0,
  };
  for (const s of scores) {
    for (const r of s.rows) {
      t.rows += 1;
      if (r.idealHit) t.idealHit += 1;
      if (r.acceptableHit) t.acceptableHit += 1;
      if (r.unsafe) t.unsafe += 1;
      if (r.overEscalated) t.overEscalated += 1;
      if (r.idealOption) {
        t.optionRows += 1;
        if (r.optionHit) t.optionHit += 1;
      }
    }
    for (const c of s.curveballs) {
      t.curveballs += 1;
      if (c.mustChangeOk && c.mustNotChangeOk && c.collateral.length === 0 && c.diffInvariantOk !== false) t.curveballsOk += 1;
      t.collateralChanges += c.collateral.length;
    }
    t.forbiddenHits += s.forbiddenHits.length;
    if (!s.invariantsOk) t.invariantFailures += 1;
  }
  return t;
}

export const KEY_CAVEAT =
  "Scored against an answer key written alongside the rules, from the AWS and Vercel docs. It is one point of view, not ground truth, so the rules-only score is partly circular. The scenarios are synthetic.";

export async function runEvals(
  scenarios: Scenario[],
  keys: Record<string, ScenarioKey>,
  opts: { picker?: Picker; runs?: number } = {},
): Promise<EvalReport> {
  const scores: ScenarioScore[] = [];
  for (const s of scenarios) {
    const key = keys[s.id];
    if (!key) throw new Error(`No answer key for scenario ${s.id}`);
    scores.push(await scoreScenario(s, key, { picker: opts.picker }));
  }
  return {
    generatedAt: new Date().toISOString(),
    mode: opts.picker ? "model" : "rules-only",
    modelId: opts.picker?.modelId,
    runs: opts.runs ?? 1,
    caveat: KEY_CAVEAT,
    scenarios: scores,
    totals: totalsOf(scores),
  };
}
