import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const connectionString =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@127.0.0.1:5432/daoyan_dev?schema=public";

declare global {
  // eslint-disable-next-line no-var
  var __daoyanPool: Pool | undefined;
}

// Next.js dev 模式热更新会重复求值模块，复用全局连接池避免连接泄漏
const pool =
  global.__daoyanPool ??
  new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
  });

if (process.env.NODE_ENV !== "production") {
  global.__daoyanPool = pool;
}

export const db = drizzle(pool, { schema });
export { pool, schema };
