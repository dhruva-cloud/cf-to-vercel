import { handleListDistributions } from "@/lib/api/assess-handler";
import { realDeps } from "@/lib/api/deps";

export const maxDuration = 30;

export async function GET(req: Request) {
  void req.headers; // request-time, never prerendered (see api/status)
  return handleListDistributions(realDeps);
}
