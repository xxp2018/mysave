import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 构建产物目录可改道：.next 一旦被别的进程写成非本用户的 ACL，
  // 非提权进程既删不掉也打不开（next build 打开 .next/trace 会 EPERM），
  // 这时用 NEXT_DIST_DIR 指到一个干净目录继续构建，不必重启系统。
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // monorepo 内的 TS 源码包需要显式转译
  transpilePackages: ["@repo/db", "@repo/shared"],
  // TOS SDK 只在 Node 侧用，别让 bundler 把 browser 版本打进服务端
  serverExternalPackages: ["@volcengine/tos-sdk"],
  // pnpm workspace 根目录，避免 Next 误判项目根
  outputFileTracingRoot: path.join(process.cwd(), "../.."),
  experimental: {
    // 单个素材上限 300MB（需求文档 11.4），路由处理器放行到 320MB
    serverActions: {
      bodySizeLimit: "320mb",
    },
  },
};

export default nextConfig;
