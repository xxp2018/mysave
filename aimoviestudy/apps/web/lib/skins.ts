import { BASE_TOKENS, DEFAULT_SKIN, SKINS, skinVarsCss, baseVarsCss } from "@repo/shared/tokens";

/** 把共享 token 编译成 <style> 内容：皮肤只有一处定义（packages/shared/src/tokens.ts） */
export function skinStylesheet(): string {
  const root = `:root{\n  ${baseVarsCss()}\n}`;
  const skins = SKINS.map((s) => `[data-skin="${s.code}"]{\n  ${skinVarsCss(s)}\n}`).join("\n");
  const fallback = SKINS.find((s) => s.code === DEFAULT_SKIN)!;
  return [root, skins, `:root:not([data-skin]){\n  ${skinVarsCss(fallback)}\n}`].join("\n");
}

export { SKINS, DEFAULT_SKIN };
