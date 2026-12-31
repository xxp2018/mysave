"use client";

import { useEffect } from "react";
import { trackOnce, type TrackName } from "@/lib/track";

/**
 * 页面打开打点：挂在服务端页面上用，一个页面一次。
 * 用 trackOnce 是为了防 StrictMode 双调用把「打开」记成两次。
 */
export function PageViewTrack({ name, targetId }: { name: TrackName; targetId?: string }) {
  useEffect(() => {
    trackOnce(`view:${name}:${targetId ?? ""}`, name, targetId ? { targetType: "video", targetId } : {});
  }, [name, targetId]);
  return null;
}
