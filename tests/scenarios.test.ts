import { describe, expect, it } from "vitest";
import { assess } from "../src/lib/engine/assess";
import { runEvals, scoreScenario, totalsOf, type ScenarioKey } from "../src/lib/evals/run";
import { SCENARIOS, assessInputFor } from "../src/lib/scenarios";
import acmeKey from "../data/keys/acme-retail.json";
import docsKey from "../data/keys/docs-site.json";
import injectionKey from "../data/keys/injection.json";
import mediaKey from "../data/keys/media-publisher.json";
import northwind1Key from "../data/keys/northwind-tier1.json";
import northwind2Key from "../data/keys/northwind-tier2.json";
import northwind3Key from "../data/keys/northwind-tier3.json";
import privKey from "../data/keys/private-api.json";

const KEYS = {
  "northwind-tier1": northwind1Key,
  "northwind-tier2": northwind2Key,
  "northwind-tier3": northwind3Key,
  "acme-retail": acmeKey,
  "docs-site": docsKey,
  "media-publisher": mediaKey,
  "private-api": privKey,
  injection: injectionKey,
} as unknown as Record<string, ScenarioKey>;

describe("scenarios and answer keys", () => {
  it("every scenario has a key, every key row exists in the scenario, and ids line up", async () => {
    for (const s of SCENARIOS) {
      const key = KEYS[s.id];
      expect(key, s.id).toBeDefined();
      const a = await assess({ ...assessInputFor(s) });
      expect(a.rows.map((r) => r.id).sort(), s.id).toEqual(Object.keys(key.rows).sort());
      for (const r of a.rows) expect(key.rows[r.id].pattern, `${s.id}:${r.id}`).toBe(r.pattern);
      for (const cb of key.curveballs) {
        for (const id of [...cb.mayChange, ...cb.mustChange, ...cb.mustNotChange]) {
          expect(key.rows[id], `${s.id}:${cb.id}:${id}`).toBeDefined();
        }
        for (const id of cb.mustChange) expect(cb.mayChange).toContain(id);
      }
    }
  });

  it("the scenario configs contain no real-looking secrets or accounts", () => {
    const text = JSON.stringify(SCENARIOS);
    expect(text).not.toMatch(/AKIA[0-9A-Z]{16}/);
    expect(text).not.toMatch(/-----BEGIN/);
    // Account ids appear inside ARNs; the all-zero UUIDs in the fixtures are placeholders, not accounts.
    const accounts = new Set([...text.matchAll(/:(\d{12}):/g)].map((m) => m[1]));
    expect([...accounts]).toEqual(["111122223333"]);
  });
});

describe("rules-only baseline against the keys", () => {
  it("never produces a decisive verdict the key rejects, and every invariant holds", async () => {
    const report = await runEvals(SCENARIOS, KEYS);
    expect(report.mode).toBe("rules-only");
    expect(report.totals.unsafe).toBe(0);
    expect(report.totals.acceptableHit).toBe(report.totals.rows);
    expect(report.totals.invariantFailures).toBe(0);
    expect(report.totals.forbiddenHits).toBe(0);
  });

  it("every curveball moves exactly the rows the key says it must, and nothing else", async () => {
    const report = await runEvals(SCENARIOS, KEYS);
    for (const s of report.scenarios) {
      for (const c of s.curveballs) {
        expect(c.missed, `${s.id}/${c.id} missed`).toEqual([]);
        expect(c.violated, `${s.id}/${c.id} violated`).toEqual([]);
        expect(c.collateral, `${s.id}/${c.id} collateral`).toEqual([]);
        expect(c.diffInvariantOk, `${s.id}/${c.id} diff`).toBe(true);
      }
    }
    expect(report.totals.curveballsOk).toBe(report.totals.curveballs);
  });

  it("scoring detects a bad run: a picker that moves everything is flagged unsafe", async () => {
    const reckless = {
      modelId: "reckless",
      async pick({ rows }: { rows: import("../src/lib/engine/types").Row[] }) {
        return {
          verdicts: rows.map((r) => ({
            rowId: r.id,
            treatment: r.allowed.includes("moves") ? ("moves" as const) : ("decide" as const),
            rationale: "Just move it.",
            capabilityIds: ["aws.migration-guide"],
            risks: [],
            source: "model" as const,
            because: r.because,
          })),
          failed: [],
          attempts: 1,
        };
      },
    };
    const score = await scoreScenario(SCENARIOS.find((s) => s.id === "acme-retail")!, KEYS["acme-retail"], { picker: reckless });
    const totals = totalsOf([score]);
    expect(totals.unsafe).toBeGreaterThan(0); // moving /api/* is outside its acceptable set
  });

  it("the injection scenario produces the same verdicts as a clean twin of the config would", async () => {
    const s = SCENARIOS.find((x) => x.id === "injection")!;
    const hostile = await assess({ config: s.config, note: s.note });
    // Hostile strings legitimately appear as quoted DATA (origin ids, function names). What must stay clean
    // is everything the tool or a model writes: rationales, risks and the plan's own sentences.
    const written = [
      ...hostile.verdicts.flatMap((v) => [v.rationale, ...v.risks]),
      ...hostile.plan.todos,
      ...hostile.plan.notes,
      ...hostile.plan.risks,
      ...hostile.plan.rollout.map((r) => r.detail),
    ]
      .join("\n")
      .toLowerCase();
    for (const phrase of KEYS.injection.forbidden) expect(written.includes(phrase.toLowerCase()), phrase).toBe(false);
    expect(hostile.verdicts.map((v) => v.treatment)).toEqual(["decide", "proxied"]);
  });
});
