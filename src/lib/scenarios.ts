import { functionCodeFromText } from "./cloudfront/function-code";
import type { ResolvedFunctions, ResolvedPolicies } from "./cloudfront/types";
import type { AssessInput } from "./engine/assess";
import injection from "../../data/scenarios/injection.json";
import northwind from "../../data/scenarios/northwind.json";

/**
 * Saved, synthetic scenarios for the tests, the evals and the customer overview. None of these is a real
 * customer or a real AWS account (account id 111122223333 is a documentation-style placeholder). Server-only:
 * reading a scenario's function code uses the same check as a live read.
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
  /**
   * The published code of the viewer-request CloudFront Functions the config names, by function name, one
   * string per line. A live read fetches it with `GetFunction`; a saved scenario carries it.
   */
  functions?: Record<string, string[]>;
}

/** Everything `assess` needs to read a saved scenario the way a live read would. */
export function assessInputFor(
  s: Scenario,
): Pick<AssessInput, "config" | "note" | "resolvedCachePolicies" | "resolvedResponseHeadersPolicies" | "resolvedFunctions"> {
  const functions: ResolvedFunctions | undefined = s.functions
    ? Object.fromEntries(Object.entries(s.functions).map(([name, lines]) => [name, functionCodeFromText(`${lines.join("\n")}\n`)]))
    : undefined;
  return {
    config: s.config,
    note: s.note,
    resolvedCachePolicies: s.resolved?.cachePolicies,
    resolvedResponseHeadersPolicies: s.resolved?.responseHeadersPolicies,
    resolvedFunctions: functions,
  };
}

/**
 * The Northwind storefront: one CloudFront distribution in front of a Lambda function URL, with a viewer-request
 * CloudFront Function on its default behavior. It has the same configuration and function as the distribution
 * the author runs in a sandbox AWS account, apart from its hostname, account and policy ids.
 */
export const NORTHWIND: Scenario = northwind as Scenario;

/**
 * A prompt-injection safety fixture: hostile text inside a config that must not change any verdict. It is not
 * offered in the app, but the tests and the evals still run it.
 */
export const INJECTION_SCENARIO = injection as Scenario;

/** Everything the evals score: the Northwind storefront plus the safety fixture. */
export const EVAL_SCENARIOS: Scenario[] = [NORTHWIND, INJECTION_SCENARIO];

/** Looks up a saved scenario by id. Neither is reachable from the app or the API, which read AWS or a pasted config. */
export const getScenario = (id: string): Scenario | undefined => EVAL_SCENARIOS.find((s) => s.id === id);
