/**
 * 作品页封面版式（需求 15.3.1：皮肤包含「作品页封面版式（8 种）」）
 *
 * 说明清楚一件事：这里改的是**作品详情页顶部标题区**的排版 ——
 * 标题字号/对齐、题签、编号、线框、竖排，以及元信息（时长/镜头/互评/作者）的摆法。
 * 不动视频本身、不动封面截图，也不会因为版式让正文跌破 14px（PRD 可读性红线）。
 *
 * 版式挂在作者身上（users.cover_layout），看片的人看到的是作者选的版式。
 * CSS 在 app/covers.css，类名 coverhead + cov-<code>。
 */

export interface CoverLayout {
  code: string;
  name: string;
  /** 一句话说明这个版式长什么样 */
  pitch: string;
  /** 选择器缩略图上示意用的三个假字号（视觉预览用，不影响真实页面） */
  preview: "block" | "serif" | "tag" | "split" | "number" | "bar" | "frame" | "vertical";
}

export const COVER_LAYOUTS: CoverLayout[] = [
  { code: "c1", name: "标准", pitch: "标题左对齐，元信息一行排开，最稳的默认版式", preview: "block" },
  { code: "c2", name: "大字压边", pitch: "衬线大标题顶满整行，长片名更有海报感", preview: "serif" },
  { code: "c3", name: "题签", pitch: "标题收进一块纸签里居中，像影展的片名条", preview: "tag" },
  { code: "c4", name: "双栏", pitch: "左边标题、右边元信息竖排，信息一眼分栏", preview: "split" },
  { code: "c5", name: "编号票根", pitch: "左上角挂 N° 编号，虚线裁切感，适合系列片", preview: "number" },
  { code: "c6", name: "主色横条", pitch: "标题反白压在一条主色横条上，主页里最显眼", preview: "bar" },
  { code: "c7", name: "细线框", pitch: "四周一圈细框留白，安静、偏展陈", preview: "frame" },
  { code: "c8", name: "竖排题名", pitch: "标题竖排挂在右侧，古装、武侠题材最合", preview: "vertical" },
];

export const DEFAULT_COVER_LAYOUT = COVER_LAYOUTS[0]!.code;

export function findCoverLayout(code: string | null | undefined): CoverLayout {
  return COVER_LAYOUTS.find((c) => c.code === code) ?? COVER_LAYOUTS[0]!;
}

/** 归一化成能安全塞进 className 的 code */
export function resolveCoverLayout(code: string | null | undefined): string {
  return findCoverLayout(code).code;
}
