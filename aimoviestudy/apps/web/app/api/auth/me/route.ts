import { getCurrentUser } from "@/lib/auth";
import { ok, toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return ok({ user: await getCurrentUser() });
  } catch (err) {
    return toErrorResponse(err);
  }
}
