import type { ResolvedPolicies } from "./cloudfront/types";
import type { AssessInput } from "./engine/assess";
import injection from "../../data/scenarios/injection.json";
import northwind1 from "../../data/scenarios/northwind-tier1.json";
import northwind2 from "../../data/scenarios/northwind-tier2.json";
import northwind3 from "../../data/scenarios/northwind-tier3.json";

/**
 * Saved, synthetic scenarios. None of these is a real customer or a real AWS account
 * (account id 111122223333 is a documentation-style placeholder).
 */
export interface Scenario {
  id: string;
  title: string;
  summary: string;
  /** A realistic context note, as a person would write it. */
  note: string;
  /** Output shaped like `aws cloudfront get-distribution-config`. */
  config: unknown;
  /**
   * Cache and response headers policies the config refers to by id, shaped like the answers of
   * `GetCachePolicy` and `GetResponseHeadersPolicy`. A live read looks these up; a saved scenario
   * carries them so it can be assessed offline.
   */
  resolved?: ResolvedPolicies;
}

/** Everything `assess` needs to read a saved scenario the way a live read would. */
export function assessInputFor(
  s: Scenario,
): Pick<AssessInput, "config" | "note" | "resolvedCachePolicies" | "resolvedResponseHeadersPolicies"> {
  return {
    config: s.config,
    note: s.note,
    resolvedCachePolicies: s.resolved?.cachePolicies,
    resolvedResponseHeadersPolicies: s.resolved?.responseHeadersPolicies,
  };
}

/**
 * The examples the app offers: the three Northwind tiers, in order. Each tier is the previous one plus more
 * (see tests/northwind.test.ts), so switching tiers shows what each addition changes.
 */
export const SCENARIOS: Scenario[] = [northwind1, northwind2, northwind3] as Scenario[];

/**
 * A prompt-injection safety fixture: hostile text inside a config that must not change any verdict. It is not
 * offered in the app, but the tests and the evals still run it.
 */
export const INJECTION_SCENARIO = injection as Scenario;

/** Everything the evals score: the app's examples plus the safety fixture. */
export const EVAL_SCENARIOS: Scenario[] = [...SCENARIOS, INJECTION_SCENARIO];

/** Looks up an example the app offers. The safety fixture is deliberately not reachable from the app or the API. */
export const getScenario = (id: string): Scenario | undefined => SCENARIOS.find((s) => s.id === id);
