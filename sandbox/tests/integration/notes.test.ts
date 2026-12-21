import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Fail loudly without a database; skip only when SKIP_DB_TESTS=1 is set explicitly.
const skip = process.env.SKIP_DB_TESTS === "1";
if (!skip && !process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is not set. Start the database (see sandbox/.env.example) " +
      "or set SKIP_DB_TESTS=1 to skip the integration tests on purpose.",
  );
}

describe.skipIf(skip)("notes API against PostgreSQL", async () => {
  const { closePool, getPool } = await import("../../src/lib/db.ts");
  const { migrate } = await import("../../src/lib/migrate.ts");
  const { GET, POST } = await import("../../src/app/api/notes/route.ts");

  const post = (body: string) =>
    POST(
      new Request("http://localhost/api/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    );

  beforeAll(async () => {
    await migrate(getPool());
  });

  beforeEach(async () => {
    await getPool().query("truncate notes restart identity");
  });

  afterAll(async () => {
    await closePool();
  });

  it("migrations are idempotent", async () => {
    expect(await migrate(getPool())).toEqual([]);
  });

  it("creates a note and lists it", async () => {
    const created = await post(JSON.stringify({ body: "first note" }));
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ id: "1", body: "first note" });

    const listed = await GET();
    expect(listed.status).toBe(200);
    const notes = (await listed.json()) as { body: string }[];
    expect(notes.map((n) => n.body)).toEqual(["first note"]);
  });

  it.each([
    ["invalid JSON", "{not json"],
    ["empty body", JSON.stringify({ body: "" })],
    ["extra field", JSON.stringify({ body: "x", id: 99 })],
  ])("returns 400 for %s and stores nothing", async (_label, payload) => {
    const response = await post(payload);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid note." });
    const count = await getPool().query<{ n: string }>("select count(*) as n from notes");
    expect(count.rows[0]?.n).toBe("0");
  });

  it("stores injection-shaped input literally", async () => {
    const body = "'); drop table notes; --";
    expect((await post(JSON.stringify({ body }))).status).toBe(201);
    const rows = await getPool().query<{ body: string }>("select body from notes");
    expect(rows.rows).toEqual([{ body }]);
  });
});
