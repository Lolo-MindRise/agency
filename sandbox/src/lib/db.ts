import pg from "pg";

let pool: pg.Pool | undefined;

/** Shared pool for DATABASE_URL. Fails fast when the variable is missing. */
export function getPool(): pg.Pool {
  if (pool === undefined) {
    const connectionString = process.env.DATABASE_URL;
    if (connectionString === undefined || connectionString === "") {
      throw new Error("DATABASE_URL is not set. See sandbox/.env.example.");
    }
    pool = new pg.Pool({ connectionString });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool !== undefined) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}
