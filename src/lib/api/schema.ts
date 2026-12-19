import { z } from "zod";
import { NOTE_MAX } from "../engine/assess";
import { OPTION_IDS, PRESET_IDS, TREATMENTS } from "../engine/types";

/** Largest request body the demo accepts. A big real distribution config is well under this. */
export const MAX_BODY_BYTES = 250_000;

const id = (n: number) => z.string().min(1).max(n);

const VerdictSchema = z.strictObject({
  rowId: id(40),
  treatment: z.enum(TREATMENTS),
  option: z.enum(OPTION_IDS).optional(),
  rationale: z.string().max(400),
  noteQuote: z.string().max(200).optional(),
  capabilityIds: z.array(id(60)).max(6),
  risks: z.array(z.string().max(200)).max(3),
  source: z.enum(["rules", "model", "rules-fallback", "constraint", "human"]),
  because: z.array(z.enum(PRESET_IDS)).max(3),
});

/** What the browser echoes back from a previous result. Re-validated server-side before reuse. */
export const SnapshotSchema = z.strictObject({
  noteHash: id(32),
  configHash: id(32),
  constraints: z.array(z.enum(PRESET_IDS)).max(3),
  rows: z.array(z.strictObject({ id: id(40), hash: id(32) })).max(40),
  verdicts: z.array(VerdictSchema).max(40),
});

export const AssessRequestSchema = z.strictObject({
  source: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("json"), config: z.unknown() }),
    z.strictObject({ kind: z.literal("aws"), distributionId: id(20) }),
  ]),
  note: z.string().max(NOTE_MAX).optional(),
  presets: z.array(z.enum(PRESET_IDS)).max(3).optional(),
  /** A constraint in the user's own words (the live "curveball"). Mapped onto presets by a small model. */
  freeText: z.string().max(300).optional(),
  prior: SnapshotSchema.optional(),
  overrides: z.record(id(40), z.enum(OPTION_IDS)).optional(),
  rulesOnly: z.boolean().optional(),
});

export type AssessRequest = z.infer<typeof AssessRequestSchema>;

export const DeployRequestSchema = z.strictObject({ distributionId: id(20) });
