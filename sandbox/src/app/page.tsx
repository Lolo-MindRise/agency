import { listNotes } from "../lib/notes.ts";

// Read the database on every request, never at build time.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const notes = await listNotes();
  return (
    <main>
      <h1>Notes</h1>
      {notes.length === 0 ? (
        <p>No notes yet.</p>
      ) : (
        <ul>
          {notes.map((note) => (
            <li key={note.id}>
              <time dateTime={note.createdAt}>{note.createdAt}</time> {note.body}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
