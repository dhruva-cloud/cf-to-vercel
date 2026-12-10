/**
 * Model routing. All calls go through Vercel AI Gateway using plain "creator/model" strings,
 * so swapping a model is an env var, not a code change.
 *
 * Auth: on Vercel the Gateway uses the deployment's OIDC token automatically; locally set
 * AI_GATEWAY_API_KEY. Spend limits are configured per key in the dashboard, not here.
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
