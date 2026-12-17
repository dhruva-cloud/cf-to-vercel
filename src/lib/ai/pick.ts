import {
  APICallError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  RetryError,
  generateText,
  type LanguageModel,
} from "ai";
import { ModelUnavailableError, type Picker, type PickerOutcome } from "../engine/assess";
import { PRESET_IDS, type PresetId, type Row, type ModelPick, type Verdict } from "../engine/types";
import { validatePicks, type PickIssue } from "../engine/verdicts";
import {
  classifyModelId,
  fallbackModelIds,
  gatewayProviderOptions,
  pickModelId,
} from "./models";
import { buildClassifyPrompt, buildPrompt, buildRepairPrompt, CLASSIFY_SYSTEM, SYSTEM_PROMPT } from "./prompt";
import { ClassifySchema, PicksSchema } from "./schema";

export interface PickerConfig {
  /** A model id string routed through AI Gateway, or a model instance (tests). */
  model?: LanguageModel | string;
  timeoutMs?: number;
  /** SDK-level retries for transient errors (rate limits, 5xx). Each one adds backoff. */
  maxRetries?: number;
}

const labelOf = (m: LanguageModel | string): string => (typeof m === "string" ? m : (m as { modelId?: string }).modelId ?? "custom-model");

/** Maps SDK/network failures to a short, secret-free reason. Never forwards the original message. */
function unavailable(e: unknown): ModelUnavailableError {
  // The SDK wraps the final transient failure in a RetryError; look at what actually failed.
  const err = RetryError.isInstance(e) ? (e.lastError ?? e) : e;
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : "";
  const status = APICallError.isInstance(err) ? err.statusCode : undefined;
  const body = APICallError.isInstance(err) && typeof err.responseBody === "string" ? err.responseBody : "";
  // For the server logs only: the error class, HTTP status and the Gateway's error type, never a message.
  const type = body.match(/"type"\s*:\s*"([a-z_]{1,64})"/)?.[1];
  console.error("model call failed", { name: name || typeof err, status, type });
  if (/abort|timeout/i.test(name) || /abort|timed? ?out/i.test(msg)) return new ModelUnavailableError("model call timed out");
  // A spent AI Gateway budget answers 402 with type quota_for_entity_exceeded, and the SDK may surface it under
  // another status or class. This check comes before the credentials one because the key-budget message
  // starts with "API key", which would otherwise read as a credentials problem.
  if (status === 402 || /quota_for_entity_exceeded|budget exceeded/i.test(`${msg} ${body}`)) {
    return new ModelUnavailableError("the model budget for this period is used up");
  }
  if (status === 401 || status === 403 || /api key|authenticat|unauthori|oidc|credential/i.test(msg)) {
    return new ModelUnavailableError("AI Gateway credentials missing or rejected");
  }
  if (status === 429) return new ModelUnavailableError("rate limited");
  if (status !== undefined && status >= 500) return new ModelUnavailableError(`provider error (${status})`);
  return new ModelUnavailableError("model call failed");
}

async function callModel(
  model: LanguageModel | string,
  prompt: string,
  timeoutMs: number,
  maxRetries: number,
): Promise<ModelPick[]> {
  try {
    const { output } = await generateText({
      model,
      output: Output.object({
        schema: PicksSchema,
        name: "assessment_picks",
        description: "One pick per CloudFront behavior row.",
      }),
      system: SYSTEM_PROMPT,
      prompt,
      temperature: 0,
      maxOutputTokens: 3500,
      maxRetries,
      abortSignal: AbortSignal.timeout(timeoutMs),
      providerOptions: gatewayProviderOptions("assess"),
    });
    return output.picks;
  } catch (e) {
    // The model answered but not in the requested shape: treat as "all rows invalid", not as an outage.
    if (NoObjectGeneratedError.isInstance(e) || NoOutputGeneratedError.isInstance(e)) return [];
    throw unavailable(e);
  }
}

/**
 * Picker backed by generateText + Output.object through AI Gateway.
 * Flow: ask -> validate against the rules -> one targeted repair for rejected rows -> report what is
 * still invalid so the pipeline can fall back to the rules default for just those rows.
 */
export function createPicker(cfg: PickerConfig = {}): Picker {
  const model = cfg.model ?? pickModelId();
  const timeoutMs = cfg.timeoutMs ?? 25_000;
  const maxRetries = cfg.maxRetries ?? 1;
  return {
    modelId: labelOf(model),
    async pick({ rows, note, constraints }): Promise<PickerOutcome> {
      // An outage on the first call propagates: the pipeline then shows the rules-only result.
      const first = await callModel(model, buildPrompt(rows, note, constraints), timeoutMs, maxRetries);
      const firstPass = validatePicks(rows, first, note);
      let verdicts: Verdict[] = firstPass.verdicts;
      let issues: PickIssue[] = firstPass.issues;
      let attempts = 1;

      const rejected = (is: PickIssue[], pool: Row[]) => pool.filter((r) => is.some((i) => i.rowId === r.id));
      const retryRows = rejected(issues, rows);
      if (retryRows.length) {
        attempts = 2;
        try {
          const second = await callModel(model, buildRepairPrompt(retryRows, note, constraints, issues), timeoutMs, maxRetries);
          const again = validatePicks(retryRows, second, note);
          verdicts = [...verdicts, ...again.verdicts];
          issues = again.issues;
        } catch (e) {
          // The first pass already produced valid verdicts for some rows; keep them and let the
          // rest fall back to the rules instead of discarding everything.
          if (!(e instanceof ModelUnavailableError)) throw e;
          issues = retryRows.map((r) => ({ rowId: r.id, problem: "model unavailable during the repair attempt" }));
        }
      }
      const have = new Set(verdicts.map((v) => v.rowId));
      const failed = rows
        .filter((r) => !have.has(r.id))
        .map((r) => ({ rowId: r.id, problem: issues.find((i) => i.rowId === r.id)?.problem ?? "no valid pick" }));
      return { verdicts, failed, attempts };
    },
  };
}

/** Maps a free-text constraint onto presets with a small, cheap model. */
export async function classifyConstraint(
  text: string,
  cfg: { model?: LanguageModel | string; timeoutMs?: number; maxRetries?: number } = {},
): Promise<PresetId[]> {
  const model = cfg.model ?? classifyModelId();
  try {
    const { output } = await generateText({
      model,
      output: Output.object({ schema: ClassifySchema, name: "constraint_match" }),
      system: CLASSIFY_SYSTEM,
      prompt: buildClassifyPrompt(text),
      temperature: 0,
      maxOutputTokens: 300,
      maxRetries: cfg.maxRetries ?? 1,
      abortSignal: AbortSignal.timeout(cfg.timeoutMs ?? 12_000),
      providerOptions: gatewayProviderOptions("classify"),
    });
    return output.matches.filter((m): m is PresetId => (PRESET_IDS as readonly string[]).includes(m));
  } catch (e) {
    if (NoObjectGeneratedError.isInstance(e) || NoOutputGeneratedError.isInstance(e)) return [];
    throw unavailable(e);
  }
}

export { fallbackModelIds };
