import { NextResponse } from "next/server";
import { destroySession } from "@/lib/auth";
import { ok, toErrorResponse } from "@/lib/http";

export async function POST(req: Request) {
  try {
    await destroySession();
    // 原生表单提交（浏览器直连）走 303 跳回首页，前端 fetch 则拿到 JSON
    const contentType = req.headers.get("content-type") ?? "";
    if (contentType.includes("form-urlencoded") || contentType.includes("multipart/form-data")) {
      return NextResponse.redirect(new URL("/", req.url), 303);
    }
    return ok({});
  } catch (err) {
    return toErrorResponse(err);
  }
}
