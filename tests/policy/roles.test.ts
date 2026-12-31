// The roles of the task flow (ADR-0004): what each one may use, and that the copy Claude Code loads
// is the one in core/, which Manuel reviewed. Only he writes that copy, so after a change to a
// role the first test fails until he has installed it.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { BASELINE, noProblems, rejects, ROOT } from './lib/common.ts';
import { notInstalled, pinned, roleFiles } from './lib/roles.ts';

const core = roleFiles(join(ROOT, 'core'));
type Files = Record<string, string>;

describe('the roles', () => {
  test('roles: the installed copies equal core', () => noProblems(notInstalled(core, roleFiles(join(ROOT, '.claude')))));
  test('roles: model, effort, tools and turn limit are the baseline\'s', () => noProblems(pinned(core, BASELINE.roles)));
});

describe('the checks on roles reject', () => {
  const reviewer = 'agents/reviewer.md';
  const change = (from: string | RegExp, to: string) => (files: Files): void => {
    const before = files[reviewer] ?? '';
    files[reviewer] = before.replace(from, to);
    assert.notEqual(files[reviewer], before, `the test changes nothing: ${String(from)}`);
  };

  test('another model, effort, tool or limit, and roles that nobody has looked at', () => {
    rejects((files) => pinned(files, BASELINE.roles), core, {
      'another model': change('claude-opus-5-6', 'opus'),
      'no model': change(/^model:.*\n/m, ''),
      'another effort': change('effort: high', 'effort: low'),
      'one more tool': change('Glob, Grep, Bash', 'Glob, Grep, Bash, Write'),
      'every tool': change(/^tools:.*\n/m, ''),
      'no turn limit': change(/^maxTurns:.*\n/m, ''),
      'a permission mode': change('effort: high', 'effort: high\npermissionMode: acceptEdits'),
      'no first lines': change(/^---\n/, ''),
      'a missing role': (files) => void delete files[reviewer],
      'a new role': (files) => void (files['agents/other.md'] = files[reviewer] ?? ''),
      'a file next to a skill': (files) => void (files['skills/task/run.sh'] = 'true\n'),
      'a command that runs when the skill loads': (files) => void (files['skills/task/SKILL.md'] += '\n!`ls`\n'),
    });
  });

  test('an installed copy that is missing, changed, extra or a link', () => {
    rejects((active) => notInstalled(core, active), core, {
      'missing': (active) => void delete active[reviewer],
      'changed': change('effort: high', 'effort: low'),
      'extra': (active) => void (active['agents/other.md'] = 'x'),
    });
    const dir = mkdtempSync(join(tmpdir(), 'policy-roles-'));
    try {
      for (const [rel, text] of Object.entries(core)) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), text);
      }
      noProblems(notInstalled(core, roleFiles(dir)));
      rmSync(join(dir, reviewer));
      symlinkSync(join(ROOT, 'core', reviewer), join(dir, reviewer));
      assert.deepEqual(notInstalled(core, roleFiles(dir)), [`.claude/${reviewer} differs from core/${reviewer}`]);
      // The sandbox's placeholder for a folder that is not there.
      rmSync(join(dir, 'agents'), { recursive: true });
      writeFileSync(join(dir, 'agents'), '');
      assert.equal(notInstalled(core, roleFiles(dir)).length, 3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
