import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@repo/db";
import { videoAssets, videoImages } from "@repo/db/schema";

/**
 * 作品类型（v62）：M3 要求「发布作品」支持视频 / 图集 / 文字三种。
 * 三条都落在 videos 表里，用 kind 区分，读路径（刷片流、发现流、精选、作品页）按 kind 分支渲染 ——
 * 这样点赞、互评、收藏、举报、标签、专题全都不用复制一套。
 */
export const POST_KINDS = ["gallery", "text"] as const;
export type PostKind = (typeof POST_KINDS)[number];

export const POST_LIMITS = {
  /** 图集最少两张：一张图没什么可翻的，直接当封面发视频更合适 */
  galleryMin: 2,
  /** 图集最多 12 张：再多就不是「一组图」而是一个相册了 */
  galleryMax: 12,
  /** 文字正文 40～5000 字：太短没内容，太长不适合手机上读 */
  bodyMin: 40,
  bodyMax: 5000,
} as const;

export function isPostKind(raw: unknown): raw is PostKind {
  return typeof raw === "string" && (POST_KINDS as readonly string[]).includes(raw);
}

/** 作品类型的中文说法：卡片角标、作品页眉都用它 */
export function kindLabel(kind: string | null | undefined): string {
  if (kind === "gallery") return "图集";
  if (kind === "text") return "文字";
  return "视频";
}

/** 图集条目：assetId 用来拼 /api/media/<assetId>，宽高给页面留位防跳动 */
export interface PostImage {
  assetId: string;
  orderIndex: number;
  width: number | null;
  height: number | null;
  mime: string | null;
}

/** 按翻页顺序取一帖的图；不是图集或没图就返回空数组（调用方不用先判 kind） */
export async function fetchPostImages(videoId: string): Promise<PostImage[]> {
  const rows = await db
    .select({
      assetId: videoImages.assetId,
      orderIndex: videoImages.orderIndex,
      width: videoAssets.width,
      height: videoAssets.height,
      mime: videoAssets.mime,
    })
    .from(videoImages)
    .innerJoin(videoAssets, eq(videoAssets.id, videoImages.assetId))
    .where(eq(videoImages.videoId, videoId))
    .orderBy(asc(videoImages.orderIndex));
  return rows;
}

/**
 * 一次查多条作品的图数，给列表页做「1/6」角标用。
 * 只统计张数，不拉图本身 —— 列表页不需要每张图。
 */
export async function fetchImageCounts(videoIds: string[]): Promise<Map<string, number>> {
  if (!videoIds.length) return new Map();
  const rows = await db
    .select({ videoId: videoImages.videoId, assetId: videoImages.assetId })
    .from(videoImages)
    .where(inArray(videoImages.videoId, videoIds));
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.videoId, (out.get(r.videoId) ?? 0) + 1);
  return out;
}

/** 文字作品在卡片上的摘要：去掉空行，压成一个短句 */
export function textExcerpt(body: string | null | undefined, max = 60): string {
  const flat = (body ?? "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max)}…`;
}
