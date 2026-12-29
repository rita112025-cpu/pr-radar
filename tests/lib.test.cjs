// Run with: node --test tests/lib.test.cjs
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractConditions, normalizeRepos, fetchOpenPrs, keepRepoFilter } = require('../lib.js');

const checks = (state) => ({ nodes: [{ commit: { statusCheckRollup: state ? { state } : null } }] });

function pr(overrides) {
  return {
    id: 'PR_1', number: 1, title: 't', url: 'https://github.com/o/r/pull/1', isDraft: false, body: '',
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', author: { login: 'someone' },
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null,
    baseRefName: 'main', headRefName: 'x', commits: checks('SUCCESS'), ...overrides,
  };
}

function repo(...nodes) {
  return { nameWithOwner: 'o/r', isPrivate: false, isArchived: false, url: 'https://github.com/o/r', pullRequests: { totalCount: nodes.length, nodes } };
}

const categoryOf = (overrides) => normalizeRepos([repo(pr(overrides))])[0].category;

test('only a PR GitHub reports as mergeable is ready', () => {
  assert.equal(categoryOf({}), 'ready');
  assert.equal(categoryOf({ commits: checks(null) }), 'ready');
  assert.equal(categoryOf({ mergeStateStatus: 'HAS_HOOKS' }), 'ready');
});

test('PRs that cannot be merged yet are on hold', () => {
  assert.equal(categoryOf({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }), 'hold');
  assert.equal(categoryOf({ mergeStateStatus: 'UNSTABLE', commits: checks('PENDING') }), 'hold');
  assert.equal(categoryOf({ commits: checks('PENDING') }), 'hold');
  assert.equal(categoryOf({ mergeStateStatus: 'BEHIND' }), 'hold');
  assert.equal(categoryOf({ mergeStateStatus: 'BLOCKED' }), 'hold');
});

test('a required review is a review, not ready', () => {
  assert.equal(categoryOf({ reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED' }), 'review');
});

test('a draft stays a draft unless its conflict state is unknown', () => {
  assert.equal(categoryOf({ isDraft: true }), 'draft');
  assert.equal(categoryOf({ isDraft: true, mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }), 'draft');
  assert.equal(categoryOf({ isDraft: true, mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }), 'hold');
});

test('conflicts and failed checks need fixing, for bots too', () => {
  assert.equal(categoryOf({ mergeable: 'CONFLICTING' }), 'fix');
  assert.equal(categoryOf({ commits: checks('ERROR') }), 'fix');
  assert.equal(categoryOf({ author: { login: 'dependabot' }, commits: checks('ERROR') }), 'fix');
  assert.equal(categoryOf({ author: { login: 'dependabot' } }), 'bot');
});

test('a PR the token cannot read is skipped', () => {
  assert.equal(normalizeRepos([repo(null, pr())]).length, 1);
});

test('checked items are done', () => {
  assert.deepEqual(extractConditions('## 尚未驗證\n- [x] 手機版\n- [ ] 平板\n', 1).unverified, ['平板']);
  assert.deepEqual(extractConditions('## 尚未驗證\n- [x] 手機版\n', 1).unverified, []);
  assert.deepEqual(extractConditions('- [X] 合併前跑 migration', 1).blockers, []);
  assert.deepEqual(extractConditions('- [ ] 合併前跑 migration', 1).blockers, ['合併前跑 migration']);
});

test('a section that only says "none" is empty', () => {
  assert.deepEqual(extractConditions('## 待決定\n無\n', 1).decisions, []);
  assert.deepEqual(extractConditions('## Open questions\n- None.\n', 1).decisions, []);
  assert.deepEqual(extractConditions('## 合併前必做\n無\n', 1).blockers, []);
  assert.deepEqual(extractConditions('## 待決定\n無法決定要用哪個格式\n', 1).decisions, ['無法決定要用哪個格式']);
});

test('subheadings belong to the section above them', () => {
  assert.deepEqual(extractConditions('## 待決定\n### 格式\n- JSON 還是 CSV？\n## 變更\n- 新增頁面\n', 1).decisions, ['JSON 還是 CSV？']);
  assert.deepEqual(extractConditions('## 待決定\n### 要不要改用 JSON？\n', 1).decisions, ['要不要改用 JSON？']);
  assert.deepEqual(extractConditions('## 未驗證\n### 已驗證\n- 桌面版\n', 1).unverified, []);
});

test('plain sections are still read', () => {
  const c = extractConditions('## 待決定\n- 甲\n  - 細節\n- 乙\n\n## 未驗證\n尚未實機測試\n', 1);
  assert.deepEqual(c.decisions, ['甲', '乙']);
  assert.deepEqual(c.unverified, ['尚未實機測試']);
});

test('only PRs of the same repo are dependencies', () => {
  const deps = (body) => extractConditions(body, 1, 'o/r').deps;
  assert.deepEqual(deps('depends on #12'), [12]);
  assert.deepEqual(deps('depends on O/R#12'), [12]);
  assert.deepEqual(deps('depends on other/repo#12'), []);
  assert.deepEqual(deps('基於 other/repo#12，修正 #5'), []);
});

test('the repo filter is dropped when the new data lacks that repo', () => {
  assert.equal(keepRepoFilter('o/r', [{ repo: 'o/r' }]), 'o/r');
  assert.equal(keepRepoFilter('o/gone', [{ repo: 'o/r' }]), '');
});

function fakeGitHub(refresh) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const { query, variables } = JSON.parse(init.body);
    calls.push(variables);
    const data = query.includes('nodes(ids:')
      ? refresh(calls.length)
      : { user: { repositories: { pageInfo: { hasNextPage: false }, nodes: [repo(pr({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }), null)] } } };
    return data ? new Response(JSON.stringify({ data })) : new Response('down', { status: 502 });
  };
  return { calls, run: () => fetchOpenPrs({ token: 'x', mode: 'public', login: 'o', fetchFn, wait: async () => {} }) };
}

test('an unknown merge state is asked for again', async () => {
  const gh = fakeGitHub(() => ({ nodes: [{ id: 'PR_1', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }] }));
  assert.equal((await gh.run()).prs[0].category, 'fix');
  assert.deepEqual(gh.calls[1], { ids: ['PR_1'] });
  assert.equal(gh.calls.length, 2);
});

test('retries stop, and a failed retry keeps the list', async () => {
  const still = fakeGitHub(() => ({ nodes: [{ id: 'PR_1', mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }] }));
  assert.equal((await still.run()).prs[0].category, 'hold');
  assert.equal(still.calls.length, 3);

  const failed = await fakeGitHub(() => null).run();
  assert.equal(failed.prs[0].category, 'hold');
  assert.equal(failed.warnings.length, 1);
});
