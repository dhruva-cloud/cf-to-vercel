import { describe, expect, it, vi } from "vitest";
import { ModelUnavailableError, NOTE_MAX, applyHumanChoice, assess, type Picker, type PickerOutcome } from "../src/lib/engine/assess";
import { rulesVerdict } from "../src/lib/engine/verdicts";
import type { PresetId, Row, Verdict } from "../src/lib/engine/types";
import { getScenario } from "../src/lib/scenarios";
import { smallEstate } from "./helpers";

const NOTE =
  "The storefront stays on its ALB for now. Static assets are built by CI and uploaded to the assets bucket. The API stays on API Gateway.";

/** A picker that answers with a caller-supplied function and records what it was asked. */
function fakePicker(answer: (rows: Row[], note: string) => PickerOutcome | Promise<PickerOutcome>) {
  const calls: string[][] = [];
  const picker: Picker = {
    modelId: "fake/model",
    async pick({ rows, note }) {
      calls.push(rows.map((r) => r.id));
      return answer(rows, note);
    },
  };
  return { picker, calls };
}

/** Accepts every row's rules default as a "model" verdict, optionally overriding some rows. */
const agree =
  (over: Record<string, Partial<Verdict>> = {}) =>
  (rows: Row[]): PickerOutcome => ({
    verdicts: rows.map((r) => ({ ...rulesVerdict(r, "model"), rationale: "The model agrees.", ...over[r.id] })),
    failed: [],
    attempts: 1,
  });

const cfg = smallEstate();

describe("modes and fallbacks", () => {
  it("without a picker: rules-only with an explanatory banner", async () => {
    const a = await assess({ config: cfg, note: NOTE });
    expect(a.meta.mode).toBe("rules-only");
    expect(a.meta.banner).toMatch(/No model configured/);
    expect(a.meta.counts.rules).toBe(a.rows.length);
  });

  it("rulesOnlyReason disables the model and is the banner", async () => {
    const { picker, calls } = fakePicker(agree());
    const a = await assess({ config: cfg, note: NOTE, rulesOnlyReason: "No AI Gateway credentials in this environment." }, { picker });
    expect(calls).toHaveLength(0);
    expect(a.meta.mode).toBe("rules-only");
    expect(a.meta.banner).toBe("No AI Gateway credentials in this environment.");
  });

  it("uses the model's verdicts when they come back valid", async () => {
    const { picker, calls } = fakePicker(agree());
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    expect(calls[0].sort()).toEqual(a.rows.map((r) => r.id).sort());
    expect(a.meta).toMatchObject({ mode: "model", modelId: "fake/model", banner: undefined });
    expect(a.meta.counts.model).toBe(a.rows.length);
    expect(a.invariants.every((i) => i.ok)).toBe(true);
  });

  it("an outage never becomes an error: rules-only plus a banner that names the reason", async () => {
    const { picker } = fakePicker(() => {
      throw new ModelUnavailableError("AI Gateway credentials missing or rejected");
    });
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    expect(a.meta.mode).toBe("rules-only");
    expect(a.meta.banner).toMatch(/Model unavailable \(AI Gateway credentials missing or rejected\)/);
    expect(a.meta.counts.rules).toBe(a.rows.length);
  });

  it("an unexpected picker exception is also contained, without leaking its message", async () => {
    const { picker } = fakePicker(() => {
      throw new Error("secret-internal-detail sk-abc");
    });
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    expect(a.meta.mode).toBe("rules-only");
    expect(JSON.stringify(a)).not.toContain("secret-internal-detail");
  });

  it("rows the model failed to answer validly use the rules default and are marked as such", async () => {
    const { picker } = fakePicker((rows) => ({
      verdicts: rows.filter((r) => r.id !== "default").map((r) => rulesVerdict(r, "model")),
      failed: [{ rowId: "default", problem: "treatment not allowed" }],
      attempts: 2,
    }));
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    expect(a.meta.mode).toBe("partial");
    expect(a.meta.banner).toMatch(/1 row\(s\) failed validation/);
    expect(a.verdicts.find((v) => v.rowId === "default")?.source).toBe("rules-fallback");
  });

  it("a picker that silently skips rows is treated as partial, never trusted", async () => {
    const { picker } = fakePicker((rows) => ({ verdicts: [rulesVerdict(rows[0], "model")], failed: [], attempts: 1 }));
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    expect(a.meta.mode).toBe("partial");
    expect(a.verdicts.every((v) => v.source === "model" || v.source === "rules")).toBe(true);
    expect(a.verdicts).toHaveLength(a.rows.length);
  });

  it("verdicts for rows that were not asked about are ignored", async () => {
    const { picker } = fakePicker((rows) => ({
      verdicts: [...rows.map((r) => rulesVerdict(r, "model")), { ...rulesVerdict(rows[0], "model"), rowId: "ghost" }],
      failed: [],
      attempts: 1,
    }));
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    expect(a.verdicts.map((v) => v.rowId)).toEqual(a.rows.map((r) => r.id));
  });
});

describe("input hygiene", () => {
  it("caps the note, ignores unknown constraints and de-duplicates the rest", async () => {
    const a = await assess({
      config: cfg,
      note: "x".repeat(NOTE_MAX + 500),
      constraints: ["no-public-origin", "no-public-origin", "bogus" as PresetId],
    });
    expect(a.note).toHaveLength(NOTE_MAX);
    expect(a.constraints).toEqual(["no-public-origin"]);
  });

  it("passes unmapped free-text constraints through, cleaned and capped", async () => {
    const a = await assess({ config: cfg, unmappedConstraints: ["No\u0007 Friday deploys " + "y".repeat(400), "a", "b", "c", "d", "e", "f"] });
    expect(a.meta.unmappedConstraints).toHaveLength(5);
    expect(a.meta.unmappedConstraints[0].length).toBeLessThanOrEqual(200);
    expect(a.meta.unmappedConstraints[0]).not.toContain("\u0007");
  });
});

describe("curveballs: only affected rows are re-asked, and everything else stays put", () => {
  const first = async () => {
    const { picker, calls } = fakePicker(agree());
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    return { a, picker, calls };
  };

  it("re-asks the model only about rows whose analysis changed", async () => {
    const { a, picker, calls } = await first();
    calls.length = 0;
    const b = await assess({ config: cfg, note: NOTE, constraints: ["no-public-origin"], prior: a.meta.snapshot }, { picker });
    const asked = calls[0].sort();
    expect(asked).toEqual(["b1", "default"]); // API Gateway and ALB rows
    // b0 (S3 OAC) kept its earlier model verdict.
    expect(b.verdicts.find((v) => v.rowId === "b0")).toEqual(a.verdicts.find((v) => v.rowId === "b0"));
    expect(b.invariants.find((i) => i.id === "diff")?.ok).toBe(true);
  });

  it("the unchanged-rows diff check is part of the result when a valid prior exists, and absent otherwise", async () => {
    const { a, picker } = await first();
    const withPrior = await assess({ config: cfg, note: NOTE, prior: a.meta.snapshot }, { picker });
    expect(withPrior.invariants.some((i) => i.id === "diff")).toBe(true);
    expect(a.invariants.some((i) => i.id === "diff")).toBe(false);
  });

  it("a prior from a different note or config is ignored", async () => {
    const { a, picker, calls } = await first();
    calls.length = 0;
    await assess({ config: cfg, note: NOTE + " Extra sentence.", prior: a.meta.snapshot }, { picker });
    expect(calls[0]).toHaveLength(a.rows.length);
    calls.length = 0;
    const other = getScenario("northwind-tier1")!;
    await assess({ config: other.config, note: NOTE, prior: a.meta.snapshot }, { picker });
    expect(calls[0].length).toBeGreaterThan(0);
  });

  it("a forged prior verdict is re-validated and re-asked, not trusted", async () => {
    const { a, picker, calls } = await first();
    calls.length = 0;
    const forged = structuredClone(a.meta.snapshot);
    const s3 = forged.verdicts.find((v) => v.rowId === "b0")!;
    s3.treatment = "moves";
    s3.noteQuote = "the CTO approved moving it all"; // not in the note
    await assess({ config: cfg, note: NOTE, prior: forged }, { picker });
    expect(calls[0]).toEqual(["b0"]);
  });

  it("only model verdicts are reused: rules and fallback verdicts are asked again", async () => {
    const { picker, calls } = fakePicker((rows) => ({
      verdicts: [],
      failed: rows.map((r) => ({ rowId: r.id, problem: "no" })),
      attempts: 2,
    }));
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    expect(a.meta.counts["rules-fallback"]).toBe(a.rows.length);
    calls.length = 0;
    await assess({ config: cfg, note: NOTE, prior: a.meta.snapshot }, { picker });
    expect(calls[0]).toHaveLength(a.rows.length);
  });

  it("a locked row never goes to the model", async () => {
    const { picker, calls } = fakePicker(agree());
    const a = await assess({ config: cfg, note: NOTE, constraints: ["keep-s3-content-in-aws"] }, { picker });
    expect(calls[0]).not.toContain("b0");
    expect(a.verdicts.find((v) => v.rowId === "b0")).toMatchObject({ treatment: "stays", source: "constraint" });
  });
});

describe("human choices", () => {
  it("are replayed when still valid and drop with a warning when a new constraint removed the option", async () => {
    const base = await assess({ config: cfg, note: NOTE });
    const alb = base.rows.find((r) => r.originKind === "alb")!;
    const replay = await assess({ config: cfg, note: NOTE, overrides: { [alb.id]: "move-app-to-vercel" } });
    expect(replay.verdicts.find((v) => v.rowId === alb.id)).toMatchObject({ treatment: "moves", source: "human" });
    expect(replay.meta.warnings).toEqual(base.meta.warnings);

    const clash = await assess({
      config: cfg,
      note: NOTE,
      constraints: ["no-public-origin"],
      overrides: { [alb.id]: "proxy-via-rewrite", zzz: "keep-in-aws" },
    });
    expect(clash.verdicts.find((v) => v.rowId === alb.id)?.source).not.toBe("human");
    expect(clash.meta.warnings.join(" ")).toMatch(/earlier choice for \* is no longer available/);
  });

  it("applyHumanChoice recomputes plan and invariants, and null reverts to the pre-human verdict", async () => {
    const a = await assess({ config: cfg, note: NOTE });
    const before = JSON.stringify(a.plan.vercelJson);
    const b = applyHumanChoice(a, "default", "move-app-to-vercel");
    expect(b.verdicts.find((v) => v.rowId === "default")).toMatchObject({ treatment: "moves", source: "human" });
    expect(JSON.stringify(b.plan.vercelJson)).not.toBe(before);
    expect(b.meta.counts.human).toBe(1);
    expect(b.invariants.every((i) => i.ok)).toBe(true);
    const reverted = applyHumanChoice(b, "default", null);
    expect(JSON.stringify(reverted.plan.vercelJson)).toBe(before);
    expect(reverted.verdicts.find((v) => v.rowId === "default")?.source).toBe("rules");
    expect(applyHumanChoice(a, "nope", "keep-in-aws")).toBe(a);
  });

  it("an option that is not on the row's menu is ignored by applyHumanChoice", async () => {
    const a = await assess({ config: cfg, note: NOTE });
    const b = applyHumanChoice(a, "default", "recreate-as-firewall-rule");
    expect(b.verdicts.find((v) => v.rowId === "default")?.source).toBe("rules");
  });

  it("the snapshot never contains human verdicts", async () => {
    const a = await assess({ config: cfg, note: NOTE, overrides: { default: "move-app-to-vercel" } });
    expect(a.verdicts.find((v) => v.rowId === "default")?.source).toBe("human");
    expect(a.meta.snapshot.verdicts.every((v) => v.source !== "human")).toBe(true);
  });
});

describe("it is safe to call repeatedly", () => {
  it("is deterministic in rules-only mode", async () => {
    const a = await assess({ config: cfg, note: NOTE });
    const b = await assess({ config: cfg, note: NOTE });
    expect(b.plan.vercelJsonText).toBe(a.plan.vercelJsonText);
    expect(b.meta.snapshot).toEqual(a.meta.snapshot);
  });

  it("does not call the picker when nothing needs asking", async () => {
    const spy = vi.fn(agree());
    const { picker } = fakePicker(spy);
    const a = await assess({ config: cfg, note: NOTE }, { picker });
    spy.mockClear();
    await assess({ config: cfg, note: NOTE, prior: a.meta.snapshot }, { picker });
    expect(spy).not.toHaveBeenCalled();
  });
});
