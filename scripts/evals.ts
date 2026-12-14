/**
 * Runs every scenario and curveball and scores the result against the answer keys.
 *
 *   npm run evals              rules only (no network, no credentials). Writes data/evals/rules-only.json
 *   npm run evals -- --model   rules + model through AI Gateway. Writes data/evals/model.json
 *
 * The model run needs AI Gateway credentials: AI_GATEWAY_API_KEY in .env.local, or an OIDC token
 * from `vercel env pull`. Results are one run per scenario; model output is not guaranteed to be
 * identical across runs, so the report records the run count instead of implying determinism.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPicker } from "../src/lib/ai/pick";
import { gatewayAvailable, pickModelId } from "../src/lib/ai/models";
import { runEvals, type EvalReport, type ScenarioKey } from "../src/lib/evals/run";
import { SCENARIOS } from "../src/lib/scenarios";
import acme from "../data/keys/acme-retail.json";
import docs from "../data/keys/docs-site.json";
import injection from "../data/keys/injection.json";
import media from "../data/keys/media-publisher.json";
import northwind1 from "../data/keys/northwind-tier1.json";
import northwind2 from "../data/keys/northwind-tier2.json";
import northwind3 from "../data/keys/northwind-tier3.json";
import priv from "../data/keys/private-api.json";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(join(root, f));
  } catch {
    /* no such file: fine */
  }
}

const KEYS = {
  "northwind-tier1": northwind1,
  "northwind-tier2": northwind2,
  "northwind-tier3": northwind3,
  "acme-retail": acme,
  "docs-site": docs,
  "media-publisher": media,
  "private-api": priv,
  injection,
} as unknown as Record<string, ScenarioKey>;

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${Math.round((100 * n) / d)}% (${n}/${d})`);

function print(r: EvalReport) {
  const t = r.totals;
  console.log(`\nMode: ${r.mode}${r.modelId ? ` (${r.modelId})` : ""}, runs: ${r.runs}`);
  for (const s of r.scenarios) {
    console.log(`\n${s.title} [${s.id}] mode=${s.mode} invariants=${s.invariantsOk ? "ok" : "FAILED"}`);
    for (const row of s.rows) {
      const flag = row.unsafe ? "UNSAFE" : row.idealHit ? "ideal" : row.acceptableHit ? "ok" : "off";
      console.log(`  ${row.pattern.padEnd(14)} ${row.treatment.padEnd(8)} ${String(row.option ?? "").padEnd(26)} ${row.source.padEnd(14)} ${flag}`);
    }
    for (const c of s.curveballs) {
      const ok = c.mustChangeOk && c.mustNotChangeOk && c.collateral.length === 0 && c.diffInvariantOk !== false;
      console.log(`  curveball ${c.id}: ${ok ? "ok" : "FAILED"} changed=[${c.changed.join(",")}]${c.missed.length ? ` missed=[${c.missed}]` : ""}${c.violated.length ? ` violated=[${c.violated}]` : ""}${c.collateral.length ? ` collateral=[${c.collateral}]` : ""}`);
    }
    if (s.forbiddenHits.length) console.log(`  FORBIDDEN PHRASES in model text: ${s.forbiddenHits.join(", ")}`);
  }
  console.log("\nTotals");
  console.log(`  ideal verdicts        ${pct(t.idealHit, t.rows)}`);
  console.log(`  acceptable verdicts   ${pct(t.acceptableHit, t.rows)}`);
  console.log(`  unsafe verdicts       ${t.unsafe}`);
  console.log(`  over-escalated        ${pct(t.overEscalated, t.rows)}`);
  console.log(`  ideal option          ${pct(t.optionHit, t.optionRows)}`);
  console.log(`  curveballs fully ok   ${pct(t.curveballsOk, t.curveballs)} (collateral changes: ${t.collateralChanges})`);
  console.log(`  forbidden phrases     ${t.forbiddenHits}`);
  console.log(`  invariant failures    ${t.invariantFailures}`);
}

async function main() {
  const useModel = process.argv.includes("--model");
  if (useModel && !gatewayAvailable()) {
    console.error("No AI Gateway credentials found. Set AI_GATEWAY_API_KEY in .env.local (or run `vercel env pull`), then retry.");
    process.exit(1);
  }
  const picker = useModel ? createPicker() : undefined;
  if (useModel) console.log(`Running with model ${pickModelId()} through AI Gateway...`);
  const report = await runEvals(SCENARIOS, KEYS, { picker });
  print(report);
  const outDir = join(root, "data", "evals");
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, useModel ? "model.json" : "rules-only.json");
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
  console.log(`\nWrote ${file}`);
  if (report.totals.unsafe > 0 || report.totals.invariantFailures > 0 || report.totals.forbiddenHits > 0) process.exitCode = 2;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
