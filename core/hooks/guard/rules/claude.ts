// Starting Claude Code from an agent (R2). A new session chooses its own permission mode, settings and
// hooks, so what is blocked here could be done there.
import { basename } from 'node:path';
import { LAUNCHERS, type Cmd } from '../shell/analyze.ts';
import { exact, pathOf } from '../shell/words.ts';
import { add, where, type RuleCtx } from './context.ts';
import { scriptOf } from './protected.ts';

/** The command, and the package that npx and pnpm dlx run, with or without a version. */
const NAME = /^claude(-code)?(@.*)?$/;
/** The files behind them: the claude command is a link to .../claude/versions/<version>. */
const FILE = /\/claude\/versions\/[^/]+$|\/@anthropic-ai\/claude-code[^/]*\//;
/** The same names inside the text that a terminal multiplexer and the like receive. */
const IN_TEXT = /(^|[\s/'";&|(])claude(-code)?(@\S*)?(?=$|[\s'";&|)])/;
const ONLY_PRINTS: readonly string[] = ['--version', '-v', '--help', '-h'];

export function checkClaude(cmd: Cmd, ctx: RuleCtx): void {
  const [head, ...args] = cmd.argv;
  if (head === undefined || cmd.name === null) return;
  const script = scriptOf(cmd);
  const isIt = NAME.test(basename(head.text)) || FILE.test(pathOf(head, cmd.cwd) ?? '') || (script?.path != null && FILE.test(script.path));
  const launched = LAUNCHERS.has(cmd.name) && args.some((a) => IN_TEXT.test(a.text));
  if (!isIt && !launched) return;
  const own = script !== null && script.word !== head ? script.args : args;
  if (isIt && own.length > 0 && own.every((a) => exact(a) && ONLY_PRINTS.includes(a.text))) return;
  add(ctx, 'G-R2-claude-session', 'deny', `${head.raw} starts Claude Code; agents never start another session, only claude --version and claude --help. Use the Agent tool for a subagent${where(cmd)}.`);
}
