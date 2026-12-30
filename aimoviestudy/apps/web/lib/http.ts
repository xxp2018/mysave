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

/** 统一兜底：把 Unauthorized / BadRequest 翻译成 401 / 400，其余 500 */
export function toErrorResponse(err: unknown): Response {
  if (err instanceof Error) {
    if (err.name === "Unauthorized") return fail("请先登录", 401);
    if (err.name === "BadRequest") return fail(err.message, 400);
  }
  console.error("[api]", err);
  return fail("服务器内部错误", 500);
}
