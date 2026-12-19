import { Frame } from "@/components/Frame";
import { Workbench } from "@/components/Workbench";

/**
 * The tool opens on Live AWS: the browser lists the distributions the read-only role can see and assesses
 * the first one with the rules alone, so opening the page costs no model call. Pasting a config is optional.
 */
export default function Home() {
  return (
    <Frame current="tool">
      <Workbench />
    </Frame>
  );
}
