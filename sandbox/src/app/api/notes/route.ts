import { createNote, listNotes, validateNoteInput } from "../../../lib/notes.ts";

export async function GET(): Promise<Response> {
  return Response.json(await listNotes());
}

export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid note." }, { status: 400 });
  }
  const result = validateNoteInput(payload);
  if (!result.ok) {
    return Response.json({ error: "Invalid note." }, { status: 400 });
  }
  return Response.json(await createNote(result.value), { status: 201 });
}
