import acme from "../../data/scenarios/acme-retail.json";
import docs from "../../data/scenarios/docs-site.json";
import injection from "../../data/scenarios/injection.json";
import media from "../../data/scenarios/media-publisher.json";
import priv from "../../data/scenarios/private-api.json";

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
}

export const SCENARIOS: Scenario[] = [acme, docs, media, priv, injection] as Scenario[];

export const getScenario = (id: string): Scenario | undefined => SCENARIOS.find((s) => s.id === id);
