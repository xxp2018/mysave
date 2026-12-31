import fs from "node:fs/promises";
import { desc, eq } from "drizzle-orm";
import { db } from "@repo/db";
import { comments, diagnoses, favorites, likes, videoAssets, videos } from "@repo/db/schema";
import { requireUser } from "@/lib/auth";
import { ensureLocalFile } from "@/lib/storage";
import { toErrorResponse } from "@/lib/http";
import { ZipWriter } from "@/lib/zip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 打包上限：超过就只给清单，不带媒体（避免一次把内存吃穿） */
const MAX_MEDIA_BYTES = 200 * 1024 * 1024;

/**
 * 我的数据打包下载：一个 zip 里放
 *   profile.json / videos.json / comments.json / reactions.json / diagnoses.json
 *   media/<片子 id>.mp4（自己的成片，可选）
 * 隐私政策里写的是"走站内反馈人工提供"，这个接口把它变成自助——
 * 数据本来就属于用户，不该让他等人的回复。
 */
export async function GET(req: Request) {
  try {
    const me = await requireUser();
    const url = new URL(req.url);
    const withMedia = url.searchParams.get("media") !== "0";

    const [videoRows, commentRows, likeRows, favRows, diagRows] = await Promise.all([
      db.select().from(videos).where(eq(videos.authorId, me.id)).orderBy(desc(videos.createdAt)),
      db.select().from(comments).where(eq(comments.userId, me.id)).orderBy(desc(comments.createdAt)).limit(500),
      db.select().from(likes).where(eq(likes.userId, me.id)),
      db.select().from(favorites).where(eq(favorites.userId, me.id)),
      db
        .select({ videoId: diagnoses.videoId, score: diagnoses.score, createdAt: diagnoses.createdAt })
        .from(diagnoses)
        .where(eq(diagnoses.userId, me.id))
        .orderBy(desc(diagnoses.createdAt)),
    ]);

    const zip = new ZipWriter();
    const now = new Date();

    zip.add(
      "README.txt",
      [
        "取景 · 我的数据导出",
        `导出时间：${now.toISOString()}`,
        "",
        "里面有什么：",
        "  profile.json    账号资料（不含密码散列）",
        "  videos.json     我交过的片子，含交片前的分镜稿",
        "  comments.json   我在别人片下的互评",
        "  reactions.json  我点过赞、收藏过的作品 id",
        "  diagnoses.json  我拿到的看片诊断分数",
        "  media/          我的成片原文件（可选择不要：加 ?media=0）",
        "",
        "说明：AI 生成内容标识依据《人工智能生成合成内容标识办法》，",
        "导出不影响线上数据；想彻底删除账号请走 /me 的注销入口。",
      ].join("\n"),
    );

    zip.add(
      "profile.json",
      JSON.stringify(
        {
          id: me.id,
          email: me.email,
          nickname: me.nickname,
          bio: me.bio,
          avatarUrl: me.avatarUrl,
          tier: me.tier,
          role: me.role,
          level: me.level,
          points: me.points,
        },
        null,
        2,
      ),
    );

    zip.add(
      "videos.json",
      JSON.stringify(
        videoRows.map((v) => ({
          id: v.id,
          title: v.title,
          description: v.description,
          status: v.status,
          visibility: v.visibility,
          durationSec: v.durationSec,
          width: v.width,
          height: v.height,
          likeCount: v.likeCount,
          commentCount: v.commentCount,
          shotPlan: v.shotPlan,
          hlsManifest: v.hlsManifest,
          publishedAt: v.publishedAt,
          createdAt: v.createdAt,
        })),
        null,
        2,
      ),
    );
    zip.add("comments.json", JSON.stringify(commentRows, null, 2));
    zip.add(
      "reactions.json",
      JSON.stringify(
        {
          likes: likeRows.map((r) => ({ videoId: r.videoId, at: r.createdAt })),
          favorites: favRows.map((r) => ({ videoId: r.videoId, at: r.createdAt })),
        },
        null,
        2,
      ),
    );
    zip.add("diagnoses.json", JSON.stringify(diagRows, null, 2));

    let skipped = 0;
    if (withMedia) {
      for (const v of videoRows) {
        if (!v.outputAssetId) continue;
        const [asset] = await db
          .select({ storageKey: videoAssets.storageKey })
          .from(videoAssets)
          .where(eq(videoAssets.id, v.outputAssetId))
          .limit(1);
        if (!asset) continue;
        try {
          // 本地没有就从对象存储拉回来（原片已经在 TOS，成片暂时还在本机）
          const file = await ensureLocalFile(asset.storageKey);
          const stat = await fs.stat(file);
          if (zip.size() + stat.size > MAX_MEDIA_BYTES) {
            skipped += 1;
            continue;
          }
          zip.add(`media/${v.id}.mp4`, await fs.readFile(file), stat.mtime);
        } catch {
          skipped += 1;
        }
      }
      if (skipped) {
        zip.add("media/_未包含.txt", `有 ${skipped} 条成片没打进包里（超过 200MB 或文件缺失），可在播放页单条下载。`);
      }
    }

    const buf = zip.build();
    const stamp = now.toISOString().slice(0, 10);
    return new Response(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="qujing-export-${stamp}.zip"`,
        "Content-Length": String(buf.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
