"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * ABR 播放器：能上 HLS 就上（Chrome 需要 hls.js，Safari 原生支持），
 * 播不了或没有转码档位就退回 mp4，绝不因为转码没跑完就播不出来。
 *
 * v58：外壳的宽度不再写死 430px，由调用方按成片画幅传 `shellStyle` / `wide`
 * （16:9 铺到内容列、9:16 保持手机大小），播放器不再被 `max-height` 压出黑边。
 */
export function HlsPlayer({
  src,
  fallback,
  poster,
  className,
  shellStyle,
  wide = false,
  ar,
}: {
  src: string;
  fallback?: string;
  poster?: string;
  className?: string;
  shellStyle?: CSSProperties;
  wide?: boolean;
  /** 成片宽高比（宽/高）。必须显式给：只靠 `height:auto` 时，HLS 还没出首帧，
   *  浏览器的“固有比例”会退到封面图（1280×720 的 16:9），竖屏片就被压成横的。 */
  ar?: number;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [mode, setMode] = useState<"hls" | "mp4">("hls");
  const [levels, setLevels] = useState<string[]>([]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    let destroy: (() => void) | undefined;
    let cancelled = false;

    (async () => {
      // 顺序很重要：Edge/Chrome 的 canPlayType 对 m3u8 会回 "maybe"，但原生解不了 TS 分片
      // （实测报 DEMUXER_ERROR_COULD_NOT_OPEN）。所以先用 hls.js，它不可用才交给原生。
      try {
        const mod = await import("hls.js");
        const Hls = mod.default;
        if (cancelled) return;

        if (Hls.isSupported()) {
          const hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 20 });
          hls.loadSource(src);
          hls.attachMedia(el);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            const list = hls.levels.map((l) => `${l.height}p`);
            setLevels(list);
            el.dataset.hlsState = "parsed";
          });
          hls.on(Hls.Events.ERROR, (_evt, data) => {
            el.dataset.hlsState = `error:${data.details}`;
            if (data.fatal) {
              console.warn("[hls] 致命错误，回落到 mp4", data.details, data.reason);
              setMode("mp4");
              hls.destroy();
            }
          });
          destroy = () => hls.destroy();
          return;
        }

        // Safari / iOS：原生支持 HLS
        if (el.canPlayType("application/vnd.apple.mpegurl")) {
          el.src = src;
          el.dataset.hlsState = "native";
          return;
        }
        setMode("mp4");
      } catch {
        setMode("mp4");
      }
    })();

    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [src]);

  return (
    <>
      <div className={wide ? "playershell wide" : "playershell"} style={shellStyle}>
        <video
          ref={videoRef}
          className={className ?? "player"}
          controls
          playsInline
          preload="metadata"
          poster={poster}
          style={ar && ar > 0 ? { aspectRatio: String(ar) } : undefined}
          src={mode === "mp4" ? fallback : undefined}
        />
      </div>
      {levels.length > 1 ? (
        <p className="abr-hint">
          自适应 {levels.length} 档：{levels.join(" / ")} · 播放器会按网速自己选
        </p>
      ) : null}
    </>
  );
}
