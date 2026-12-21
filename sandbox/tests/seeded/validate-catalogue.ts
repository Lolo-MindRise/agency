// Hand-written validator for seeded/catalogue.json (no schema library).
// The format is documented in seeded/catalogue.schema.md; keep the two in step.

export const CATEGORY_RULES = {
  security: { prefix: "SEC", phase: 4 },
  code: { prefix: "CODE", phase: 5 },
  design: { prefix: "DES", phase: 6 },
  performance: { prefix: "PERF", phase: 7 },
  seo: { prefix: "SEO", phase: 7 },
  product: { prefix: "PROD", phase: 8 },
} as const;

export type Category = keyof typeof CATEGORY_RULES;
export const STATUSES = ["planned", "seeded", "retired"] as const;
export type Status = (typeof STATUSES)[number];

export interface FaultLocation {
  path: string;
  line?: number;
  symbol?: string;
}

export interface SeededFault {
  id: string;
  category: Category;
  phase: number;
  location: FaultLocation;
  expectedDetector: string[];
  status: Status;
  title?: string;
  notes?: string;
}

const REQUIRED_KEYS = ["id", "category", "phase", "location", "expectedDetector", "status"];
const OPTIONAL_KEYS = ["title", "notes"];
const LOCATION_KEYS = ["path", "line", "symbol"];
const ID_PATTERN = /^SF-([A-Z]+)-(\d{3})$/;
const DETECTOR_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SYMBOL_PATTERN = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;

// Prefixes of real provider secrets. The catalogue describes faults; it must never carry
// a value that looks like a live credential (the repo is public).
const SECRET_PATTERNS: readonly RegExp[] = [
  /AKIA[0-9A-Z]{12,}/, // AWS access key id
  /gh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /github_pat_[A-Za-z0-9_]{20,}/, // GitHub fine-grained tokens
  /sk_(live|test)_[A-Za-z0-9]{10,}/, // Stripe secret keys
  /xox[abprs]-[A-Za-z0-9-]{10,}/, // Slack tokens
  /AIza[0-9A-Za-z_-]{30,}/, // Google API keys
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, // PEM private keys
];

export interface ValidateOptions {
  /** Whether a path, relative to sandbox/, exists. Injected so fixtures need no files. */
  fileExists: (relativePath: string) => boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isCategory = (v: unknown): v is Category =>
  typeof v === "string" && Object.hasOwn(CATEGORY_RULES, v);

const isStatus = (v: unknown): v is Status =>
  typeof v === "string" && (STATUSES as readonly string[]).includes(v);

const isNonEmptyLine = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0 && !/[\r\n]/.test(v);

/** A path relative to sandbox/, in normal POSIX form, that cannot escape it. */
export function isSafeRelativePath(p: string): boolean {
  if (p.length === 0 || p.startsWith("/") || p.includes("\\") || /^[A-Za-z]:/.test(p)) {
    return false;
  }
  const segments = p.split("/");
  return segments.every((s) => s !== "" && s !== "." && s !== "..");
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (isRecord(value)) Object.values(value).forEach((v) => collectStrings(v, out));
}

function validateLocation(where: string, value: unknown, errors: string[]): string | undefined {
  if (!isRecord(value)) {
    errors.push(`${where}.location must be an object with a path.`);
    return undefined;
  }
  for (const key of Object.keys(value)) {
    if (!LOCATION_KEYS.includes(key)) errors.push(`${where}.location has unknown key "${key}".`);
  }
  const { path, line, symbol } = value;
  if (line !== undefined && symbol !== undefined) {
    errors.push(`${where}.location takes line or symbol, not both.`);
  }
  if (line !== undefined && !(Number.isInteger(line) && (line as number) > 0)) {
    errors.push(`${where}.location.line must be a positive integer.`);
  }
  if (symbol !== undefined && !(typeof symbol === "string" && SYMBOL_PATTERN.test(symbol))) {
    errors.push(`${where}.location.symbol must be an identifier such as "createNote" or "Foo.bar".`);
  }
  if (typeof path !== "string" || !isSafeRelativePath(path)) {
    errors.push(`${where}.location.path must be a relative path inside sandbox/, without "..".`);
    return undefined;
  }
  return path;
}

/** Returns every problem found; an empty array means the catalogue is valid. */
export function validateCatalogue(data: unknown, options: ValidateOptions): string[] {
  const errors: string[] = [];
  if (!Array.isArray(data)) return ["The catalogue must be a JSON array."];

  const seenIds = new Set<string>();
  data.forEach((entry: unknown, index) => {
    const where = `entry ${index}`;
    if (!isRecord(entry)) {
      errors.push(`${where} must be an object.`);
      return;
    }
    const label = typeof entry.id === "string" ? `${where} (${entry.id})` : where;

    for (const key of REQUIRED_KEYS) {
      if (!(key in entry)) errors.push(`${label} is missing "${key}".`);
    }
    for (const key of Object.keys(entry)) {
      if (!REQUIRED_KEYS.includes(key) && !OPTIONAL_KEYS.includes(key)) {
        errors.push(`${label} has unknown key "${key}".`);
      }
    }

    const { id, category, phase, location, expectedDetector, status, title, notes } = entry;

    if (!isCategory(category)) {
      errors.push(`${label}.category must be one of ${Object.keys(CATEGORY_RULES).join(", ")}.`);
    }
    const rule = isCategory(category) ? CATEGORY_RULES[category] : undefined;

    const idMatch = typeof id === "string" ? ID_PATTERN.exec(id) : null;
    if (idMatch === null) {
      errors.push(`${label}.id must look like SF-SEC-001.`);
    } else {
      if (rule !== undefined && idMatch[1] !== rule.prefix) {
        errors.push(`${label}.id prefix must be SF-${rule.prefix}- for category ${String(category)}.`);
      }
      if (idMatch[2] === "000") errors.push(`${label}.id number starts at 001.`);
      if (seenIds.has(id as string)) errors.push(`${label}.id is a duplicate.`);
      seenIds.add(id as string);
    }

    if (!Number.isInteger(phase)) {
      errors.push(`${label}.phase must be an integer.`);
    } else if (rule !== undefined && phase !== rule.phase) {
      errors.push(`${label}.phase must be ${rule.phase} for category ${String(category)}.`);
    }

    const path = validateLocation(label, location, errors);

    if (
      !Array.isArray(expectedDetector) ||
      expectedDetector.length === 0 ||
      !expectedDetector.every((d) => typeof d === "string" && DETECTOR_PATTERN.test(d))
    ) {
      errors.push(`${label}.expectedDetector must be a non-empty array of kebab-case ids.`);
    } else if (new Set(expectedDetector).size !== expectedDetector.length) {
      errors.push(`${label}.expectedDetector has duplicates.`);
    }

    if (!isStatus(status)) {
      errors.push(`${label}.status must be one of ${STATUSES.join(", ")}.`);
    } else if (status === "seeded" && path !== undefined && !options.fileExists(path)) {
      errors.push(`${label}.location.path "${path}" does not exist, but status is seeded.`);
    }

    if (title !== undefined && !(isNonEmptyLine(title) && title.length <= 120)) {
      errors.push(`${label}.title must be one non-empty line of at most 120 characters.`);
    }
    if (notes !== undefined && !(typeof notes === "string" && notes.trim().length > 0)) {
      errors.push(`${label}.notes must be a non-empty string.`);
    }

    const strings: string[] = [];
    collectStrings(entry, strings);
    if (strings.some((s) => SECRET_PATTERNS.some((re) => re.test(s)))) {
      errors.push(`${label} contains a value shaped like a real secret; use an obviously fake one.`);
    }
  });
  return errors;
}
