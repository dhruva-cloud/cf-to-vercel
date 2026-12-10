import { CAPABILITY_IDS } from "../vercel/capabilities";
import { OPTIONS, defaultOptionFor } from "./rules";
import type { OptionId, ModelPick, Row, Verdict } from "./types";

import { clean } from "./util";

export { clean };

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** A quote only counts if it is long enough to mean something and really appears in the note. */
export function quoteInNote(quote: string, note: string): boolean {
  const q = norm(quote);
  return q.length >= 12 && norm(note).includes(q);
}

function capsFor(row: Row): string[] {
  const caps = row.capabilityIds.filter((c) => CAPABILITY_IDS.has(c));
  return caps.length ? caps.slice(0, 4) : ["aws.migration-guide"];
}

/** The verdict the rules alone produce (also the fallback when a model pick is rejected). */
export function rulesVerdict(row: Row, source: Verdict["source"] = "rules"): Verdict {
  if (row.locked) {
    const opt = row.locked.option ? OPTIONS[row.locked.option] : undefined;
    return {
      rowId: row.id,
      treatment: row.locked.treatment,
      option: row.locked.option,
      rationale: clean(
        `Fixed by constraint (${row.because.join(", ")}): ${opt ? opt.label.toLowerCase() : "stays on CloudFront"}.`,
        300,
      ),
      capabilityIds: capsFor(row),
      risks: row.risks.slice(0, 2).map((r) => clean(r, 160)),
      source: "constraint",
      because: row.because,
    };
  }
  const treatment = row.ruleDefault;
  const option: OptionId | undefined =
    treatment === "decide" ? row.suggestedOption : defaultOptionFor(row, treatment);
  const label = option ? OPTIONS[option].label : "";
  const rationale =
    treatment === "decide"
      ? `Needs a person to decide. ${row.risks[0] ?? ""}${label ? ` Suggested: ${label}.` : ""}`
      : `Rules default: ${label || treatment}. No note-based reason to deviate was applied.`;
  return {
    rowId: row.id,
    treatment,
    option,
    rationale: clean(rationale, 300),
    capabilityIds: capsFor(row),
    risks: row.risks.slice(0, 2).map((r) => clean(r, 160)),
    source,
    because: row.because,
  };
}

export interface PickIssue {
  rowId: string;
  problem: string;
}

/**
 * Checks model picks against the rules. A pick is accepted only if:
 *  - its treatment is in the row's allowed set;
 *  - deviating from the rules default to anything but `decide` is backed by a verbatim note quote;
 *  - any quote it gives really occurs in the note;
 *  - the option belongs to the row's menu and matches the chosen treatment;
 *  - cited capabilities exist in the matrix.
 * Everything else is reported per row so only those rows need a retry or a fallback.
 */
export function validatePicks(
  rows: Row[],
  picks: ModelPick[],
  note: string,
): { verdicts: Verdict[]; issues: PickIssue[] } {
  const verdicts: Verdict[] = [];
  const issues: PickIssue[] = [];
  const byRow = new Map<string, ModelPick[]>();
  for (const p of picks) byRow.set(p.rowId, [...(byRow.get(p.rowId) ?? []), p]);

  const rowIds = new Set(rows.map((r) => r.id));
  for (const id of byRow.keys()) {
    if (!rowIds.has(id)) issues.push({ rowId: id, problem: "unknown row id" });
  }

  for (const row of rows) {
    const found = byRow.get(row.id) ?? [];
    if (found.length !== 1) {
      issues.push({ rowId: row.id, problem: found.length === 0 ? "no pick returned" : "more than one pick returned" });
      continue;
    }
    const p = found[0];
    const problems: string[] = [];

    if (!row.allowed.includes(p.treatment)) {
      problems.push(`treatment "${p.treatment}" is not allowed (allowed: ${row.allowed.join(", ")})`);
    }
    const quote = p.noteQuote ? clean(p.noteQuote, 160) : "";
    if (quote && !quoteInNote(quote, note)) {
      problems.push("noteQuote is not a verbatim part of the context note");
    }
    const deviates = p.treatment !== row.ruleDefault && p.treatment !== "decide";
    if (deviates && !(quote && quoteInNote(quote, note))) {
      problems.push(
        `choosing "${p.treatment}" instead of the rules default "${row.ruleDefault}" needs a verbatim quote from the context note`,
      );
    }
    if (p.option) {
      const opt = row.options.find((o) => o.id === p.option);
      if (!opt) problems.push(`option "${p.option}" is not on this row's menu`);
      else if (p.treatment !== "decide" && opt.treatment !== p.treatment) {
        problems.push(`option "${p.option}" implies "${opt.treatment}", not "${p.treatment}"`);
      }
    }
    const caps = p.capabilityIds.filter((c) => CAPABILITY_IDS.has(c));
    if (p.capabilityIds.some((c) => !CAPABILITY_IDS.has(c))) {
      problems.push("cites a capability id that is not in the matrix");
    }
    if (!clean(p.rationale, 300)) problems.push("empty rationale");

    if (problems.length) {
      issues.push({ rowId: row.id, problem: problems.join("; ") });
      continue;
    }

    const option =
      p.option ?? (p.treatment === "decide" ? row.suggestedOption : defaultOptionFor(row, p.treatment));
    verdicts.push({
      rowId: row.id,
      treatment: p.treatment,
      option: option ?? undefined,
      rationale: clean(p.rationale, 300),
      noteQuote: quote || undefined,
      capabilityIds: (caps.length ? caps : capsFor(row)).slice(0, 4),
      risks: p.risks.map((r) => clean(r, 160)).filter(Boolean).slice(0, 2),
      source: "model",
      because: row.because,
    });
  }
  return { verdicts, issues };
}
