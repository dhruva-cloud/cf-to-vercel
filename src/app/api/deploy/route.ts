import { handleDeploy } from "@/lib/api/assess-handler";
import { realDeps } from "@/lib/api/deps";

export const maxDuration = 60;

export async function POST(req: Request) {
  return handleDeploy(req, realDeps);
}
