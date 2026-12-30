import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "./client";

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

async function main() {
  await migrate(db, { migrationsFolder });
  console.log("migrations applied");
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
