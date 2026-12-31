import { and, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { auditLogs, comments, reports, users, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { BadRequest, fail, ok, readJson, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  /** report：处理一条举报；video：直接对作品下手 */
  kind?: "report" | "video";
  id?: string;
  /** remove：下架；ignore：只记录不处理；restore：恢复公开 */
  action?: "remove" | "ignore" | "restore";
  note?: string;
}

/** 只有 admin / moderator 能进来；普通用户看到的是 403 而不是 404，便于排查 */
async function requireModerator() {
  const me = await requireUser();
  if (me.role !== "admin" && me.role !== "moderator") throw new BadRequest("没有权限");
  return me;
}

/**
 * 人审动作。三件事：
 * 1) 举报 → 下架目标内容（视频转 private / 评论转 reject）或仅标记处理
 * 2) 作品 → 直接下架 / 恢复
 * 3) 每次都写 audit_logs，谁在什么时候动了什么，事后能复盘
 */
export async function POST(req: Request) {
  try {
    const me = await requireModerator();
    const body = await readJson<Body>(req);
    const kind = body.kind;
    const id = body.id?.trim() ?? "";
    const action = body.action;
    if (!id) throw new BadRequest("缺少目标 id");
    if (!action || !["remove", "ignore", "restore"].includes(action)) throw new BadRequest("动作不对");

    if (kind === "report") {
      const rows = await db
        .select({
          id: reports.id,
          targetType: reports.targetType,
          targetId: reports.targetId,
          reporterId: reports.reporterId,
          handled: reports.handled,
        })
        .from(reports)
        .where(eq(reports.id, id))
        .limit(1);
      const report = rows[0];
      if (!report) throw new BadRequest("没有这条举报");
      if (report.handled && action !== "restore") return ok({ already: true });

      const now = new Date();
      const resolution = action === "remove" ? "removed" : action === "ignore" ? "ignored" : "restored";

      if (action === "remove") {
        if (report.targetType === "video") {
          await db.update(videos).set({ visibility: "private", updatedAt: now }).where(eq(videos.id, report.targetId));
        } else if (report.targetType === "comment") {
          await db.update(comments).set({ status: "reject" }).where(eq(comments.id, report.targetId));
        }
      }
      if (action === "restore") {
        if (report.targetType === "video") {
          await db.update(videos).set({ visibility: "public", updatedAt: now }).where(eq(videos.id, report.targetId));
        } else if (report.targetType === "comment") {
          await db.update(comments).set({ status: "pass" }).where(eq(comments.id, report.targetId));
        }
      }

      await db
        .update(reports)
        .set({ handled: true, resolution, handledAt: now })
        .where(eq(reports.id, id));

      // 同一目标的其他未处理举报一起结掉，避免队列里堆重复单
      if (action !== "restore") {
        await db
          .update(reports)
          .set({ handled: true, resolution, handledAt: now })
          .where(and(eq(reports.targetType, report.targetType), eq(reports.targetId, report.targetId), eq(reports.handled, false)));
      }

      await db.insert(auditLogs).values({
        actorId: me.id,
        action: `report_${resolution}`,
        targetType: report.targetType,
        targetId: report.targetId,
        detail: { reportId: id, note: body.note?.slice(0, 200) ?? null },
      });

      return ok({ resolution });
    }

    if (kind === "video") {
      const now = new Date();
      if (action === "remove") {
        await db.update(videos).set({ visibility: "private", updatedAt: now }).where(eq(videos.id, id));
      } else if (action === "restore") {
        await db.update(videos).set({ visibility: "public", updatedAt: now }).where(eq(videos.id, id));
      } else {
        return fail("作品只能下架或恢复", 400);
      }
      await db.insert(auditLogs).values({
        actorId: me.id,
        action: action === "remove" ? "video_remove" : "video_restore",
        targetType: "video",
        targetId: id,
        detail: { note: body.note?.slice(0, 200) ?? null },
      });
      return ok({ action });
    }

    throw new BadRequest("kind 只能是 report 或 video");
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function GET() {
  try {
    await requireModerator();
    const [pendingReports, recentAudits] = await Promise.all([
      db.select().from(reports).where(eq(reports.handled, false)).limit(50),
      db
        .select({
          id: auditLogs.id,
          action: auditLogs.action,
          targetId: auditLogs.targetId,
          createdAt: auditLogs.createdAt,
          actor: users.nickname,
        })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.actorId))
        .limit(20),
    ]);
    return ok({ pendingReports, recentAudits });
  } catch (err) {
    return toErrorResponse(err);
  }
}
