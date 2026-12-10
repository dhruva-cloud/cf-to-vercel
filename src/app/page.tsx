import { Frame } from "@/components/Frame";
import { Workbench } from "@/components/Workbench";
import { assess } from "@/lib/engine/assess";
import { SCENARIOS } from "@/lib/scenarios";

/**
 * The first view is computed on the server from the rules alone, so the page opens with a real result,
 * costs no model call, and does not depend on any credentials. Running the assessment adds the model's picks.
 * Only the scenario summaries and notes go to the browser; the saved configs stay on the server.
 */
export default async function Home() {
  const first = SCENARIOS[0];
  const initial = await assess({
    config: first.config,
    note: first.note,
    rulesOnlyReason: "This is the rules-only starting view. Run the assessment to add the model's picks.",
  });
  const scenarios = SCENARIOS.map(({ id, title, summary, note }) => ({ id, title, summary, note }));
  return (
    <Frame current="tool">
      <Workbench initial={initial} scenarios={scenarios} />
    </Frame>
  );
}
