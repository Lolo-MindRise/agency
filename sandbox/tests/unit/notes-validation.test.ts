import { describe, expect, it } from "vitest";
import { NOTE_MAX_LENGTH, validateNoteInput } from "../../src/lib/notes.ts";

describe("validateNoteInput", () => {
  it("accepts a valid note", () => {
    expect(validateNoteInput({ body: "hello" })).toEqual({ ok: true, value: { body: "hello" } });
  });

  it("accepts exactly the maximum length, counted in code points", () => {
    expect(validateNoteInput({ body: "a".repeat(NOTE_MAX_LENGTH) }).ok).toBe(true);
    expect(validateNoteInput({ body: "😀".repeat(NOTE_MAX_LENGTH) }).ok).toBe(true);
  });

  it.each([
    ["empty", { body: "" }],
    ["whitespace only", { body: "   \n" }],
    ["too long", { body: "a".repeat(NOTE_MAX_LENGTH + 1) }],
    ["wrong type", { body: 42 }],
    ["missing body", {}],
    ["extra field", { body: "hi", admin: true }],
    ["null", null],
    ["array", [{ body: "hi" }]],
    ["string", "hi"],
  ])("rejects %s", (_label, input) => {
    expect(validateNoteInput(input).ok).toBe(false);
  });
});
