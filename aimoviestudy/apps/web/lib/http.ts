export function ok(data: unknown, init?: ResponseInit): Response {
  return Response.json({ ok: true, ...(data as object) }, init);
}

export function fail(message: string, status = 400, extra?: Record<string, unknown>): Response {
  return Response.json({ ok: false, error: message, ...extra }, { status });
}

export async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new BadRequest("请求体不是合法 JSON");
  }
}

export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequest";
  }
}

/** 登录了但没资格（被禁言 / 被封禁 / 没有角色）：403，和 401 分开，前端才能给不同话术 */
export class Forbidden extends Error {
  readonly extra?: Record<string, unknown>;
  constructor(message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = "Forbidden";
    this.extra = extra;
  }
}

/** 找不到对象：404，和 400/403 分开，前端能说「这条没了」而不是「你填错了」 */
export class NotFound extends Error {
  constructor(message = "对象不存在") {
    super(message);
    this.name = "NotFound";
  }
}

/** 统一兜底：把 Unauthorized / BadRequest / Forbidden / NotFound 翻译成 401 / 400 / 403 / 404，其余 500 */
export function toErrorResponse(err: unknown): Response {
  if (err instanceof Error) {
    if (err.name === "Unauthorized") return fail("请先登录", 401);
    if (err.name === "BadRequest") return fail(err.message, 400);
    if (err.name === "Forbidden") return fail(err.message, 403, (err as Forbidden).extra);
    if (err.name === "NotFound") return fail(err.message, 404);
  }
  console.error("[api]", err);
  return fail("服务器内部错误", 500);
}
