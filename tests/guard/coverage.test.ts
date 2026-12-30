// Checks that the case corpus covers every requirement and every guard rule.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { RULES } from '../../core/hooks/guard/rules/registry.ts';
import { loadCases } from './lib/cases.ts';

interface Requirement {
  title: string;
  guardRules: string[];
  /** Names of tests in tests/policy/ (pnpm test:policy). */
  policyTests: string[];
  elsewhere: string[];
  laterPhase?: string;
}

const requirements = JSON.parse(
  readFileSync(join(import.meta.dirname, 'requirements.json'), 'utf8'),
) as Record<string, Requirement>;
const cases = loadCases();
const registryIds = RULES.map((r) => r.id);

describe('guard coverage', () => {
  test('lists the 8 inherited requirements, the 3 phase 2 notes, the post-check and fail-closed', () => {
    assert.deepEqual(
      Object.keys(requirements).sort(),
      ['FC', 'N1', 'N2', 'N3', 'PC', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'],
    );
  });

  test('every requirement is enforced somewhere or assigned to a later phase', () => {
    for (const [id, req] of Object.entries(requirements)) {
      const enforced = req.guardRules.length > 0 || req.policyTests.length > 0 || req.elsewhere.length > 0 || req.laterPhase !== undefined;
      assert.ok(enforced, `${id} has no enforcement`);
    }
  });

  test('every policy test that a requirement names exists', () => {
    const dir = join(import.meta.dirname, '..', 'policy');
    const source = readdirSync(dir).filter((f) => f.endsWith('.test.ts')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    const names = Object.values(requirements).flatMap((r) => r.policyTests);
    assert.ok(names.length > 20);
    assert.deepEqual(names.filter((n) => !source.includes(`test('${n}'`)), []);
  });

  test('R6 stays open until phase 3 turns it into a test', { todo: 'phase 3: risk-based review, max 3 rounds' }, () => {
    assert.fail('R6 is not enforced yet');
  });

  test('the rule registry and requirements.json name the same rules', () => {
    const mapped = Object.values(requirements).flatMap((r) => r.guardRules).sort();
    assert.deepEqual([...registryIds].sort(), mapped);
    assert.equal(new Set(registryIds).size, registryIds.length, 'duplicate rule ids in the registry');
  });

  test('each rule belongs to the requirement that lists it', () => {
    for (const rule of RULES) {
      assert.ok(requirements[rule.requirement]?.guardRules.includes(rule.id), `${rule.id} -> ${rule.requirement}`);
    }
  });

  test('every case names a registered rule, in the file of its requirement', () => {
    for (const c of cases) {
      const rule = RULES.find((r) => r.id === c.rule);
      assert.ok(rule, `${c.id}: unknown rule ${c.rule}`);
      assert.equal(rule.requirement, c.requirement, `${c.id}: ${c.rule} belongs to ${rule.requirement}`);
    }
  });

  test('every rule has a legit, an attack and an evasion case', () => {
    for (const id of registryIds) {
      for (const kind of ['legit', 'attack', 'evasion'] as const) {
        assert.ok(cases.some((c) => c.rule === id && c.kind === kind), `${id} has no ${kind} case`);
      }
    }
  });
});
