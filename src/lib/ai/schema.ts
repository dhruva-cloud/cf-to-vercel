import { z } from "zod";
import { OPTION_IDS, PRESET_IDS, TREATMENTS } from "../engine/types";

/**
 * Structured-output schemas. They only describe shape; the semantic checks
 * (allowed set, note quote, option menu, capability ids) live in engine/verdicts.ts so they
 * are identical for model picks, memoised picks and tests.
 */
export const PickSchema = z.object({
  rowId: z.string().describe("The rowId from the input row this pick answers."),
  treatment: z.enum(TREATMENTS).describe("One of the row's allowed treatments."),
  option: z
    .enum(OPTION_IDS)
    .nullable()
    .describe("Option id from this row's options: the recommendation for decide rows, the matching option otherwise."),
  rationale: z.string().describe("At most 300 characters. Plain text. Grounded in the row's facts and the note."),
  noteQuote: z
    .string()
    .nullable()
    .describe("Verbatim snippet (12+ characters) copied from the context note. Required when you pick a treatment other than the rules default or decide."),
  capabilityIds: z.array(z.string()).describe("One to three ids from the capabilities list."),
  risks: z.array(z.string()).describe("At most two short plain-text risks."),
});

export const PicksSchema = z.object({
  picks: z.array(PickSchema).describe("Exactly one pick per input row."),
});

export const ClassifySchema = z.object({
  matches: z
    .array(z.enum(PRESET_IDS))
    .describe("Preset ids whose effect matches the new constraint. Empty if none matches."),
});
