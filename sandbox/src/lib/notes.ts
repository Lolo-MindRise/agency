import { getPool } from "./db.ts";

export const NOTE_MAX_LENGTH = 500;

export interface NoteInput {
  body: string;
}

export interface Note {
  id: string;
  body: string;
  createdAt: string;
}

export type ValidationResult = { ok: true; value: NoteInput } | { ok: false; error: string };

/** Accepts exactly `{ body: string }` with 1 to 500 characters and not only whitespace. */
export function validateNoteInput(input: unknown): ValidationResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "Expected an object." };
  }
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== "body") {
    return { ok: false, error: "Expected exactly one field: body." };
  }
  const body: unknown = (input as { body: unknown }).body;
  if (typeof body !== "string") {
    return { ok: false, error: "body must be a string." };
  }
  if (body.trim().length === 0) {
    return { ok: false, error: "body must not be empty." };
  }
  // Count code points, as PostgreSQL's length() does, not UTF-16 units.
  if ([...body].length > NOTE_MAX_LENGTH) {
    return { ok: false, error: `body must be at most ${NOTE_MAX_LENGTH} characters.` };
  }
  return { ok: true, value: { body } };
}

interface NoteRow {
  id: string;
  body: string;
  created_at: Date;
}

function toNote(row: NoteRow): Note {
  return { id: row.id, body: row.body, createdAt: row.created_at.toISOString() };
}

export async function listNotes(): Promise<Note[]> {
  const result = await getPool().query<NoteRow>(
    "select id, body, created_at from notes order by id desc limit 100",
  );
  return result.rows.map(toNote);
}

export async function createNote(input: NoteInput): Promise<Note> {
  const result = await getPool().query<NoteRow>(
    "insert into notes (body) values ($1) returning id, body, created_at",
    [input.body],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error("Insert returned no row.");
  }
  return toNote(row);
}
