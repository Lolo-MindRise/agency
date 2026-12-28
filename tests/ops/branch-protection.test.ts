// scripts/check-branch-protection.ts: each setting that keeps an unapproved change out of
// main fails the check when it is off (ADR-0003). No network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { evaluate, type Protection, type Ruleset } from '../../scripts/check-branch-protection.ts';

const reviews = { required_approving_review_count: 1, dismiss_stale_reviews: true, require_code_owner_reviews: true, require_last_push_approval: true };
const good: Protection = {
  required_status_checks: { strict: true, contexts: ['verify'] },
  required_pull_request_reviews: reviews,
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
};
// What GitHub returned for main-only-manuel on 2026-12-28, plus the bypass list that only an
// administrator's token sees. Role 5 is Repository admin.
const admin = { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'pull_request' };
const goodRuleset: Ruleset = {
  name: 'main-only-manuel',
  target: 'branch',
  enforcement: 'active',
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'update' }],
  bypass_actors: [admin],
};
const failing = (p: Protection, rulesets: Ruleset[] = [goodRuleset]): string[] =>
  evaluate(p, rulesets).filter(([ok]) => ok === false).map(([, text]) => text);

describe('branch protection check', () => {
  it('passes with every setting on', () => assert.deepEqual(failing(good), []));

  const broken: [string, Protection, RegExp][] = [
    ['no approval', { ...good, required_pull_request_reviews: { ...reviews, required_approving_review_count: 0 } }, /approving review/],
    ['stale approvals kept', { ...good, required_pull_request_reviews: { ...reviews, dismiss_stale_reviews: false } }, /dismiss earlier approvals/],
    ['no code owner review', { ...good, required_pull_request_reviews: { ...reviews, require_code_owner_reviews: false } }, /code owner/],
    ['the last pusher can approve', { ...good, required_pull_request_reviews: { ...reviews, require_last_push_approval: false } }, /last push/],
    ['admins exempt', { ...good, enforce_admins: { enabled: false } }, /admins/],
    ['verify not required', { ...good, required_status_checks: { strict: true, contexts: [] } }, /verify/],
    ['outdated branches allowed', { ...good, required_status_checks: { strict: false, contexts: ['verify'] } }, /up to date/],
    ['force pushes allowed', { ...good, allow_force_pushes: { enabled: true } }, /force pushes/],
    ['deletion allowed', { ...good, allow_deletions: { enabled: true } }, /deleting/],
  ];
  for (const [name, p, message] of broken) {
    it(`fails: ${name}`, () => {
      const f = failing(p);
      assert.equal(f.length, 1);
      assert.match(f[0] ?? '', message);
    });
  }

  it('fails everything it needs when protection is empty', () => assert.ok(failing({}).length >= 8));
});

// Test T6: with the four review settings on, the App still merged a PR that Manuel had opened.
describe('ruleset that keeps the App from updating main', () => {
  const withoutBypass: Ruleset = { ...goodRuleset };
  delete withoutBypass.bypass_actors;
  const none = /no active ruleset restricts updates/;
  const bypass = /only bypass must be Repository admin, for pull requests only/;
  const broken: [string, Ruleset[], RegExp][] = [
    ['no ruleset', [], none],
    ['disabled', [{ ...goodRuleset, enforcement: 'disabled' }], none],
    ['evaluate mode only', [{ ...goodRuleset, enforcement: 'evaluate' }], none],
    ['for tags', [{ ...goodRuleset, target: 'tag' }], none],
    ['updates not restricted', [{ ...goodRuleset, rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }] }], none],
    ['another branch', [{ ...goodRuleset, conditions: { ref_name: { include: ['refs/heads/develop'], exclude: [] } } }], none],
    ['a branch excluded', [{ ...goodRuleset, conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: ['refs/heads/main'] } } }], none],
    ['no conditions', [{ ...goodRuleset, conditions: null }], none],
    ['nobody can bypass, so nobody can merge', [{ ...goodRuleset, bypass_actors: [] }], bypass],
    ['the App can bypass too', [{ ...goodRuleset, bypass_actors: [admin, { actor_id: 1, actor_type: 'Integration', bypass_mode: 'pull_request' }] }], bypass],
    ['an app instead of the role, with the same id', [{ ...goodRuleset, bypass_actors: [{ ...admin, actor_type: 'Integration' }] }], bypass],
    ['the write role can bypass', [{ ...goodRuleset, bypass_actors: [{ ...admin, actor_id: 4 }] }], bypass],
    ['admins can bypass always, so they can push', [{ ...goodRuleset, bypass_actors: [{ ...admin, bypass_mode: 'always' }] }], bypass],
    ['the bypass list is hidden from the token', [withoutBypass], /GitHub hides bypass_actors from this token.*administrator/],
    ['the bypass list is null', [{ ...goodRuleset, bypass_actors: null }], /GitHub hides bypass_actors from this token.*administrator/],
  ];
  for (const [name, rulesets, message] of broken) {
    it(`fails: ${name}`, () => {
      const f = failing(good, rulesets);
      assert.equal(f.length, 1);
      assert.match(f[0] ?? '', message);
    });
  }

  it('passes when the right ruleset is next to others: rulesets only add restrictions', () => {
    assert.deepEqual(failing(good, [{ ...goodRuleset, name: 'other', bypass_actors: [] }, goodRuleset]), []);
  });
});

describe('CODEOWNERS', () => {
  it('gives every file to Manuel and nobody else', () => {
    const text = readFileSync(join(import.meta.dirname, '..', '..', '.github', 'CODEOWNERS'), 'utf8');
    assert.deepEqual(text.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('#')), ['* @Lolo-MindRise']);
  });
});
