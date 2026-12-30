import { resolveAvatar } from "@/lib/avatar-presets";

/**
 * 头像：上传过就显示图，否则用皮肤渐变 + 昵称首字。
 * 服务端和客户端都能用（纯展示，没有状态）。
 */
export function Avatar({
  nickname,
  avatarUrl,
  size = 40,
  className = "",
  ring = false,
}: {
  nickname: string;
  avatarUrl?: string | null;
  size?: number;
  className?: string;
  ring?: boolean;
}) {
  const { kind, url, skin } = resolveAvatar(avatarUrl);
  const style = {
    width: size,
    height: size,
    fontSize: Math.max(11, Math.round(size * 0.42)),
    ...(kind === "preset" ? { background: skin.bg, color: skin.darkGlyph ? "rgba(20,20,22,0.82)" : "#fff" } : null),
  } as React.CSSProperties;

  if (kind === "upload" && url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        className={`ava ava-img${ring ? " ava-ring" : ""}${className ? ` ${className}` : ""}`}
        src={url}
        alt={nickname}
        style={{ width: size, height: size }}
        loading="lazy"
      />
    );
  }

  return (
    <span className={`ava${ring ? " ava-ring" : ""}${className ? ` ${className}` : ""}`} style={style} aria-hidden>
      {nickname.slice(0, 1)}
    </span>
  );
}
