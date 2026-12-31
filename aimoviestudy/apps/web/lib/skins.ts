import {
  BASE_TOKENS,
  DEFAULT_SKIN,
  DEFAULT_TEXTURE,
  SKINS,
  TEXTURES,
  skinVarsCss,
  baseVarsCss,
  findSkin,
  findTexture,
} from "@repo/shared/tokens";

/**
 * 把共享 token 编译成 <head> 里的 <style>：
 * 皮肤只有一处定义（packages/shared/src/tokens.ts），这里只负责拼选择器。
 *
 * 选择器用 html[data-skin="x"]（特异度 0-1-1）而不是 [data-skin]，是为了压过
 * proto.css / polish.css 里 :root 的默认调色板（0-1-0）—— 否则谁后加载谁赢，
 * 表现为「点了皮肤没反应」。
 *
 * 纹理块（html[data-texture="x"]）与皮肤块同特异度，所以必须排在其后：
 * 用户单独挑了纹理就要盖掉皮肤自带那一层。
 */
export function skinStylesheet(): string {
  const root = `:root{\n  ${baseVarsCss()}\n  color-scheme: dark;\n}`;
  const skins = SKINS.map((s) => {
    return `html[data-skin="${s.code}"]{\n  ${skinVarsCss(s)}\n  color-scheme: ${s.tone === "light" ? "light" : "dark"};\n}`;
  }).join("\n");
  // auto 不产出任何规则：跟随皮肤自带纹理
  const textures = TEXTURES.filter((t) => t.vars)
    .map((t) => {
      const vars = Object.entries(t.vars ?? {})
        .map(([k, v]) => `${k}: ${v};`)
        .join("\n  ");
      return `html[data-texture="${t.code}"]{\n  ${vars}\n}`;
    })
    .join("\n");
  const fallback = findSkin(DEFAULT_SKIN)!;
  return [
    root,
    skins,
    textures,
    `html:not([data-skin]){\n  ${skinVarsCss(fallback)}\n  color-scheme: dark;\n}`,
  ].join("\n");
}

/**
 * 主页主题（需求 15.3.1「个人主页主题与背景纹理」）：
 * 把同一套皮肤变量挂到页面里的一块容器上，而不是 <html> ——
 * 这样访客打开作者主页，看到的是作者挑的皮肤和纹理，而不是自己的。
 * 选择器是容器 + data-skin（0-1-1），跟全局块同特异度，靠"后出现"只在子树里生效。
 */
export function profileStylesheet(selector = ".pskin"): string {
  const skins = SKINS.map((s) => {
    return `${selector}[data-skin="${s.code}"]{\n  ${skinVarsCss(s)}\n  color-scheme: ${s.tone === "light" ? "light" : "dark"};\n}`;
  }).join("\n");
  const textures = TEXTURES.filter((t) => t.vars)
    .map((t) => {
      const vars = Object.entries(t.vars ?? {})
        .map(([k, v]) => `${k}: ${v};`)
        .join("\n  ");
      return `${selector}[data-texture="${t.code}"]{\n  ${vars}\n}`;
    })
    .join("\n");
  return [skins, textures].join("\n");
}
/** 存进数据库的 skin 归一化：认识的码照用，其余（含 null）回默认 */
export function resolveSkin(code: string | null | undefined): string {
  return findSkin(code)?.code ?? DEFAULT_SKIN;
}

/** 存进数据库的纹理归一化：认识的码照用，其余（含 null）回「跟随皮肤」 */
export function resolveTexture(code: string | null | undefined): string {
  return findTexture(code)?.code ?? DEFAULT_TEXTURE;
}

export { SKINS, TEXTURES, DEFAULT_SKIN, DEFAULT_TEXTURE, BASE_TOKENS, findSkin, findTexture };
