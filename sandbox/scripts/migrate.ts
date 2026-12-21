// Run with `node scripts/migrate.ts` (Node's native type stripping; no tsx).
import { closePool, getPool } from "../src/lib/db.ts";
import { migrate } from "../src/lib/migrate.ts";

try {
  const applied = await migrate(getPool());
  console.log(applied.length > 0 ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
} finally {
  await closePool();
}
