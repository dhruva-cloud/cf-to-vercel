/**
 * Model routing. All calls go through Vercel AI Gateway using plain "creator/model" strings,
 * so swapping a model is an env var, not a code change.
 *
 * Auth: on Vercel the Gateway uses the deployment's OIDC token automatically; locally set
 * AI_GATEWAY_API_KEY. Spend limits are AI Gateway budgets (team, project or API key), set in the
 * dashboard or CLI, not here. A budget is a soft cap: the request that crosses it still completes.
 */

export const pickModelId = () => process.env.PICK_MODEL || "anthropic/claude-sonnet-5.5";
export const classifyModelId = () => process.env.CLASSIFY_MODEL || "anthropic/claude-haiku-5.5";
export const fallbackModelIds = () => {
  const fromEnv = (process.env.FALLBACK_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return fromEnv.length ? fromEnv : ["anthropic/claude-haiku-5.5"];
};

/** True when there is a plausible way to authenticate to the Gateway in this environment. */
export function gatewayAvailable(): boolean {
  return Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL);
}

/**
 * Provider options passed on every call: fallbacks if the primary model fails, plus tags and a
 * generic end-user id so spend can be filtered in the Gateway dashboard.
 */
export function gatewayProviderOptions(purpose: "assess" | "classify") {
  return {
    gateway: {
      models: fallbackModelIds(),
      tags: ["cf-to-vercel", purpose],
      user: "public-demo",
    },
  };
}

export interface ModelStatus {
  enabled: boolean;
  /** Shown to the user when the model is off. */
  reason?: string;
  id?: string;
}

/**
 * Whether the model path should run in this deployment. DEMO_MODEL_ENABLED=false is a kill switch
 * for the public demo (a Gateway budget is the real, if soft, cap; this only stops spending sooner).
 */
export function modelStatus(env: Record<string, string | undefined> = process.env): ModelStatus {
  if (env.DEMO_MODEL_ENABLED === "false") {
    return { enabled: false, reason: "The model is switched off for this deployment." };
  }
  if (!gatewayAvailable()) return { enabled: false, reason: "No AI Gateway credentials in this environment." };
  return { enabled: true, id: pickModelId() };
}
