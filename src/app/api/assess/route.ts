import { handleAssess } from "@/lib/api/assess-handler";
import { realDeps } from "@/lib/api/deps";

// A model call plus a repair call fits well inside this; the picker aborts at 25 s per call.
export const maxDuration = 60;

export async function POST(req: Request) {
  return handleAssess(req, realDeps);
}
