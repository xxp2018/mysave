import { db } from "@repo/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  try {
    const res = await db.execute(sql`select 1 as ok`);
    const rows = Array.isArray(res) ? res.length : 0;
    return Response.json({
      ok: true,
      db: "up",
      rows,
      latencyMs: Date.now() - started,
      now: new Date().toISOString(),
    });
  } catch (err) {
    return Response.json(
      {
        ok: false,
        db: "down",
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 503 },
    );
  }
}
