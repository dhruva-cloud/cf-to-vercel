import { handleStatus } from "@/lib/api/assess-handler";
import { realDeps } from "@/lib/api/deps";

export async function GET(req: Request) {
  // Reading the request marks this handler as request-time under Cache Components,
  // so environment changes are never frozen into a prerendered response.
  void req.headers;
  return handleStatus(realDeps);
}
