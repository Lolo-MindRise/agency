import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateCatalogue, type SeededFault } from "./validate-catalogue.ts";

const SANDBOX_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const fileExists = (relativePath: string) => existsSync(SANDBOX_ROOT + relativePath);

describe("seeded/catalogue.json", () => {
  it("parses and passes validation", () => {
    const raw = readFileSync(SANDBOX_ROOT + "seeded/catalogue.json", "utf8");
    const data: unknown = JSON.parse(raw);
    expect(validateCatalogue(data, { fileExists })).toEqual([]);
  });
});

describe("validateCatalogue (fixtures)", () => {
  const planned: SeededFault = {
    id: "SF-SEC-001",
    category: "security",
    phase: 4,
    location: { path: "src/app/api/notes/route.ts" },
    expectedDetector: ["semgrep", "security-reviewer"],
    status: "planned",
    title: "Example planned fault",
  };
  const seeded: SeededFault = {
    id: "SF-PROD-001",
    category: "product",
    phase: 8,
    location: { path: "src/lib/notes.ts", symbol: "createNote" },
    expectedDetector: ["product-critic"],
    status: "seeded",
    notes: "Path-only and symbol locations are both allowed.",
  };
  const opts = { fileExists: (p: string) => p === "src/lib/notes.ts" };
  const check = (entries: unknown[]) => validateCatalogue(entries, opts);
  const withChange = (patch: Record<string, unknown>) => [{ ...planned, ...patch }];

  it("accepts valid entries, an empty catalogue and every category's phase", () => {
    expect(check([planned, seeded])).toEqual([]);
    expect(check([])).toEqual([]);
    expect(
      check([
        { ...planned, id: "SF-CODE-001", category: "code", phase: 5 },
        { ...planned, id: "SF-DES-001", category: "design", phase: 6 },
        { ...planned, id: "SF-PERF-001", category: "performance", phase: 7 },
        { ...planned, id: "SF-SEO-001", category: "seo", phase: 7, location: { path: "src", line: 3 } },
      ]),
    ).toEqual([]);
  });

  // A fixture that looks like a live key is assembled at runtime, so no secret-shaped
  // literal sits in this file for scanners or push protection to flag.
  const fakeSecretShaped = ["sk", "live", "x".repeat(24)].join("_");

  it.each<[string, unknown, string]>([
    ["a non-array catalogue", { faults: [] }, "must be a JSON array"],
    ["a non-object entry", ["SF-SEC-001"], "must be an object"],
    ["a missing field", [Object.fromEntries(Object.entries(planned).filter(([k]) => k !== "status"))], 'missing "status"'],
    ["an unknown field", withChange({ severity: "high" }), 'unknown key "severity"'],
    ["a bad id format", withChange({ id: "SEC-1" }), "must look like SF-SEC-001"],
    ["id number 000", withChange({ id: "SF-SEC-000" }), "starts at 001"],
    ["an id prefix not matching the category", withChange({ id: "SF-CODE-001" }), "prefix must be SF-SEC-"],
    ["a duplicate id", [planned, planned], "duplicate"],
    ["an unknown category", withChange({ category: "ux" }), "category must be one of"],
    ["a phase not matching the category", withChange({ phase: 5 }), "phase must be 4"],
    ["a non-integer phase", withChange({ phase: "4" }), "phase must be an integer"],
    ["a missing location path", withChange({ location: { line: 3 } }), "relative path inside sandbox/"],
    ["an absolute path", withChange({ location: { path: "/etc/passwd" } }), "relative path inside sandbox/"],
    ["a path escaping sandbox/", withChange({ location: { path: "src/../../CLAUDE.md" } }), "relative path inside sandbox/"],
    ["a backslash path", withChange({ location: { path: "src\\lib\\db.ts" } }), "relative path inside sandbox/"],
    ["a zero line", withChange({ location: { path: "src", line: 0 } }), "positive integer"],
    ["line and symbol together", withChange({ location: { path: "src", line: 1, symbol: "x" } }), "not both"],
    ["an unknown location key", withChange({ location: { path: "src", column: 1 } }), 'unknown key "column"'],
    ["an empty detector list", withChange({ expectedDetector: [] }), "non-empty array of kebab-case"],
    ["a non-kebab detector", withChange({ expectedDetector: ["Semgrep"] }), "non-empty array of kebab-case"],
    ["duplicate detectors", withChange({ expectedDetector: ["semgrep", "semgrep"] }), "duplicates"],
    ["an unknown status", withChange({ status: "fixed" }), "status must be one of"],
    ["a seeded entry whose file does not exist", [{ ...seeded, location: { path: "src/missing.ts" } }], "does not exist"],
    ["a multi-line title", withChange({ title: "one\ntwo" }), "title must be one non-empty line"],
    ["an empty note", withChange({ notes: " " }), "notes must be a non-empty string"],
    ["a secret-shaped value", withChange({ notes: `key ${fakeSecretShaped}` }), "shaped like a real secret"],
  ])("rejects %s", (_label, data, expected) => {
    const errors = validateCatalogue(data, opts);
    expect(errors.some((e) => e.includes(expected)), errors.join("\n")).toBe(true);
  });

  it("does not require planned entries' files to exist", () => {
    expect(check([{ ...planned, location: { path: "src/not-yet.ts" } }])).toEqual([]);
  });
});
