// scripts/check-branch-protection.ts: each setting that keeps an unapproved change out of
// main fails the check when it is off (ADR-0003). No network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { evaluate, type Protection } from '../../scripts/check-branch-protection.ts';

const reviews = { required_approving_review_count: 1, dismiss_stale_reviews: true, require_code_owner_reviews: true, require_last_push_approval: true };
const good: Protection = {
  required_status_checks: { strict: true, contexts: ['verify'] },
  required_pull_request_reviews: reviews,
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
};
const failing = (p: Protection): string[] => evaluate(p, 0).filter(([ok]) => ok === false).map(([, text]) => text);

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

describe('CODEOWNERS', () => {
  it('gives every file to Manuel and nobody else', () => {
    const text = readFileSync(join(import.meta.dirname, '..', '..', '.github', 'CODEOWNERS'), 'utf8');
    assert.deepEqual(text.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('#')), ['* @Lolo-MindRise']);
  });
});
