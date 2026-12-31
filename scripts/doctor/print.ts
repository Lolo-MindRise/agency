// How the machine doctor prints its lines. doctor.sh prints them the same way.
import { command } from './commands.ts';
import { MARKS, type Mark, type Me, type Verdict } from './types.ts';

const GUIDE = 'docs/runbooks/new-computer.md';
const INDENT = ' '.repeat(15);

export interface Area {
  part: number;
  name: string;
  checks: { id: string; title: string }[];
}

export interface Line {
  id: string;
  title: string;
  area: Area;
  verdict: Verdict;
}

/** The areas and checks of checks.txt. The names are the headings of the guide. */
export function parseChecks(text: string): Area[] {
  const areas: Area[] = [];
  for (const line of text.split('\n')) {
    const [, kind, id = '', title = ''] = /^(area|check) (\S+) (.+)$/.exec(line) ?? [];
    if (kind === 'area') areas.push({ part: Number(id), name: title, checks: [] });
    else if (kind === 'check') areas.at(-1)?.checks.push({ id, title });
    else if (line !== '' && !line.startsWith('#')) throw new Error('checks.txt has a line that is neither an area nor a check');
  }
  return areas;
}

/**
 * One line without what can steer a terminal or hide text: control characters, line breaks,
 * characters that change the direction of the text, and those that take no room.
 */
export function clean(text: string, most = 400): string {
  const safe = text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu, '?');
  return safe.length > most ? `${safe.slice(0, most)}...` : safe;
}

/** Commands and texts start at the left edge: a here-document with spaces in front would never end. */
function paste(text: string): string[] {
  return text.split('\n').map((l) => clean(l, 4000));
}

function lineOf(l: Line, me: Me): string[] {
  const out = [`  ${l.verdict.mark.padEnd(12)} ${l.title}: ${clean(l.verdict.text)}`];
  if (l.verdict.mark === 'ok') return out;
  for (const s of l.verdict.steps) {
    if (s.say !== undefined) out.push(`${INDENT}${clean(s.say)}`);
    if (s.run !== undefined) out.push(...paste(command(s.run, me, s.package, s.place)));
    if (s.put !== undefined) out.push(`${INDENT}The text to put in:`, ...paste(s.put));
  }
  out.push(`${INDENT}Guide: ${GUIDE}, part ${String(l.area.part)} (${l.area.name})`);
  return out;
}

export function exitCode(lines: readonly Line[]): number {
  return lines.every((l) => l.verdict.mark === 'ok' || l.verdict.mark === 'BY HAND') ? 0 : 1;
}

/** What to do next: the first thing to fix, then what could not be looked at, then what is by hand. */
function next(lines: readonly Line[]): string {
  const with_ = (...marks: Mark[]): Line | undefined => lines.find((l) => marks.includes(l.verdict.mark));
  const where = (l: Line): string => `${l.title} (part ${String(l.area.part)}, ${l.area.name})`;
  const fix = with_('MISSING', 'WRONG') ?? with_('NOT CHECKED');
  if (fix !== undefined) return `Do this first: ${where(fix)}. Then run the doctor again: sh scripts/doctor.sh`;
  const hand = with_('BY HAND');
  if (hand !== undefined) return `Nothing to fix. Now do what is BY HAND, first: ${where(hand)}.`;
  return 'Nothing to do.';
}

export function render(lines: readonly Line[], me: Me): string {
  const out = ['The machine doctor. It changes nothing.'];
  let part = 0;
  for (const l of lines) {
    if (l.area.part !== part) out.push('', `${String(l.area.part)}. ${l.area.name}`);
    part = l.area.part;
    out.push(...lineOf(l, me));
  }
  const count = (m: Mark): string => `${String(lines.filter((l) => l.verdict.mark === m).length)} ${m}`;
  out.push('', `Result: ${MARKS.map(count).join(', ')}`, next(lines));
  return `${out.join('\n')}\n`;
}
