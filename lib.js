// Shared by the browser page and scripts/build-data.cjs.
// Fetches open PRs with the GitHub GraphQL API and extracts merge conditions from PR bodies.
(function (root) {
  'use strict';

  const ENDPOINT = 'https://api.github.com/graphql';

  const REPO_FIELDS = `
    nameWithOwner isPrivate isArchived url
    pullRequests(states: OPEN, first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) {
      totalCount
      nodes {
        number title url isDraft createdAt updatedAt body
        author { login }
        mergeable mergeStateStatus reviewDecision baseRefName headRefName
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }`;

  const PUBLIC_QUERY = `query($login: String!, $after: String) {
    user(login: $login) {
      repositories(first: 50, after: $after, privacy: PUBLIC, ownerAffiliations: OWNER) {
        pageInfo { hasNextPage endCursor }
        nodes { ${REPO_FIELDS} }
      }
    }
  }`;

  const VIEWER_QUERY = `query($after: String) {
    viewer {
      login
      repositories(first: 50, after: $after, ownerAffiliations: OWNER) {
        pageInfo { hasNextPage endCursor }
        nodes { ${REPO_FIELDS} }
      }
    }
  }`;

  // Category order is also the sort order on the page.
  const CATEGORIES = [
    { key: 'blocked', label: '合併前必做', short: '合併前必做' },
    { key: 'decide', label: '等你決定', short: '等你決定' },
    { key: 'review', label: '等你審查', short: '等你審查' },
    { key: 'verify', label: '等你實測', short: '等你實測' },
    { key: 'fix', label: '要修：衝突或 CI 失敗', short: '要修' },
    { key: 'ready', label: '可以合併', short: '可以合併' },
    { key: 'draft', label: '草稿（無待辦）', short: '草稿' },
    { key: 'bot', label: '依賴更新（bot）', short: 'bot' },
  ];

  const RE_HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
  const RE_BULLET = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;
  const RE_UNCHECKED = /^\s*[-*+]\s+\[ \]\s+(.*)$/;
  const RE_DECIDE_HEAD = /待決定|尚待決定|待.{0,8}確認|需要你|open questions?|decisions? needed|to decide/i;
  const RE_UNVERIFIED_HEAD = /未驗證|尚未驗證|unverified|not verified|known gaps|not completed|未完成|驗收步驟/i;
  const RE_DONE_HEAD = /已驗證|已實測|已實際執行/;
  const RE_UNVERIFIED_LINE = /尚未.{0,20}(實機|實際|驗證|驗收|測試|執行)|未驗證|unverified|not (?:yet )?(?:manually )?(?:tested|verified)|never (?:executed|run)/i;
  const RE_BLOCKER =/合併前|before merg|請勿\s*merge|do not merge|don't merge|blocks? merge|merge blocker/i;
  const RE_NONBLOCK = /non-blocking|不阻擋/i;
  const RE_REVIEW = /等待.{0,10}(審查|複審|驗收)|awaiting review|needs? review|尚未經.{0,10}驗收/i;
  const RE_DEP = /(?:尚未合併|合併後|merged first|depends on|基於|接續|follow-up to|after)\D{0,12}#(\d+)|#(\d+)\D{0,8}(?:合併後|merged|才)/gi;

  function clean(text) {
    return text
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|`/g, '')
      .replace(/^\[[ xX]\]\s*/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
  }

  function addUnique(list, text) {
    const t = clean(text);
    if (t && !list.includes(t)) list.push(t);
  }

  // Split a markdown body into { heading, lines } sections; text before the first heading has heading ''.
  function sections(body) {
    const out = [{ heading: '', lines: [] }];
    let inFence = false;
    for (const line of body.split(/\r?\n/)) {
      if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const h = RE_HEADING.exec(line);
      if (h) out.push({ heading: h[2].trim(), lines: [] });
      else out[out.length - 1].lines.push(line);
    }
    return out;
  }

  // Top-level bullets of a section; falls back to the first non-empty paragraph lines.
  function sectionItems(lines) {
    const bullets = [];
    let indentBase = null;
    for (const line of lines) {
      const b = RE_BULLET.exec(line);
      if (!b) continue;
      const indent = b[1].length;
      if (indentBase === null) indentBase = indent;
      if (indent <= indentBase) bullets.push(b[2]);
    }
    if (bullets.length) return bullets;
    return lines.map((l) => l.trim()).filter(Boolean).slice(0, 3);
  }

  function extractConditions(body, ownNumber) {
    const res = { blockers: [], decisions: [], review: [], unverified: [], todos: [], deps: [] };
    if (!body) return res;
    for (const sec of sections(body)) {
      const isDecide = Boolean(sec.heading) && RE_DECIDE_HEAD.test(sec.heading);
      const isUnverified = !isDecide && Boolean(sec.heading) && RE_UNVERIFIED_HEAD.test(sec.heading);
      const isDone = Boolean(sec.heading) && RE_DONE_HEAD.test(sec.heading);
      if (isDecide) sectionItems(sec.lines).forEach((t) => addUnique(res.decisions, t));
      if (isUnverified) sectionItems(sec.lines).forEach((t) => addUnique(res.unverified, t));
      if (sec.heading && RE_BLOCKER.test(sec.heading) && !RE_NONBLOCK.test(sec.heading)) {
        addUnique(res.blockers, sec.heading);
      }
      for (const line of sec.lines) {
        const u = RE_UNCHECKED.exec(line);
        if (u) addUnique(res.todos, u[1]);
        const text = line.replace(RE_BULLET, '$2');
        // "Should we X before merging?" inside a decision section is a decision, not a blocker.
        if (!isDecide && RE_BLOCKER.test(line) && !RE_NONBLOCK.test(line)) addUnique(res.blockers, text);
        if (RE_REVIEW.test(line)) addUnique(res.review, text);
        if (!isDecide && !isUnverified && !isDone && !u && RE_UNVERIFIED_LINE.test(line)) addUnique(res.unverified, text);
        RE_DEP.lastIndex = 0;
        let m;
        while ((m = RE_DEP.exec(line))) {
          const n = Number(m[1] || m[2]);
          if (n && n !== ownNumber && !res.deps.includes(n)) res.deps.push(n);
        }
      }
    }
    // A blocker line is shown once, under blockers.
    for (const key of ['decisions', 'review', 'unverified', 'todos']) {
      res[key] = res[key].filter((t) => !res.blockers.includes(t));
    }
    return res;
  }

  function categorize(pr) {
    if (/\[bot\]$|^dependabot|^renovate/i.test(pr.author)) return pr.checks === 'FAILURE' || pr.mergeable === 'CONFLICTING' ? 'fix' : 'bot';
    if (pr.mergeable === 'CONFLICTING' || pr.checks === 'FAILURE' || pr.checks === 'ERROR') return 'fix';
    if (pr.blockers.length || pr.openDeps.length) return 'blocked';
    if (pr.decisions.length) return 'decide';
    if (pr.review.length || pr.reviewDecision === 'CHANGES_REQUESTED') return 'review';
    if (pr.unverified.length || pr.todos.length) return 'verify';
    if (pr.draft) return 'draft';
    return 'ready';
  }

  function normalizeRepos(repos) {
    const prs = [];
    for (const repo of repos) {
      if (!repo || repo.isArchived) continue;
      for (const p of repo.pullRequests.nodes) {
        const rollup = p.commits && p.commits.nodes[0] && p.commits.nodes[0].commit.statusCheckRollup;
        const cond = extractConditions(p.body || '', p.number);
        prs.push({
          repo: repo.nameWithOwner,
          repoUrl: repo.url,
          private: repo.isPrivate,
          number: p.number,
          title: p.title,
          url: p.url,
          draft: p.isDraft,
          author: (p.author && p.author.login) || 'ghost',
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          mergeable: p.mergeable,
          mergeState: p.mergeStateStatus,
          reviewDecision: p.reviewDecision,
          base: p.baseRefName,
          head: p.headRefName,
          checks: rollup ? rollup.state : null,
          ...cond,
        });
      }
    }
    const open = new Set(prs.map((p) => `${p.repo}#${p.number}`));
    for (const p of prs) {
      p.openDeps = p.deps.filter((n) => open.has(`${p.repo}#${n}`));
      p.category = categorize(p);
    }
    const order = CATEGORIES.map((c) => c.key);
    prs.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || b.updatedAt.localeCompare(a.updatedAt));
    return prs;
  }

  async function graphql(fetchFn, token, query, variables) {
    const res = await fetchFn(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const json = await res.json();
    // Partial data (e.g. a token without checks permission) is still usable.
    if (!json.data) throw new Error(`GitHub API: ${JSON.stringify(json.errors || json).slice(0, 300)}`);
    return json;
  }

  // mode 'public' needs login; mode 'viewer' lists every repo the token's user owns, private included.
  async function fetchOpenPrs({ token, mode, login, fetchFn }) {
    const repos = [];
    const warnings = [];
    let after = null;
    let viewer = login;
    for (let page = 0; page < 20; page++) {
      const json = mode === 'viewer'
        ? await graphql(fetchFn, token, VIEWER_QUERY, { after })
        : await graphql(fetchFn, token, PUBLIC_QUERY, { login, after });
      if (json.errors) json.errors.forEach((e) => warnings.push(e.message));
      const owner = mode === 'viewer' ? json.data.viewer : json.data.user;
      if (!owner) throw new Error(`找不到使用者 ${login}`);
      if (mode === 'viewer') viewer = owner.login;
      repos.push(...owner.repositories.nodes);
      if (!owner.repositories.pageInfo.hasNextPage) break;
      after = owner.repositories.pageInfo.endCursor;
    }
    const truncated = repos.filter((r) => r && r.pullRequests.totalCount > r.pullRequests.nodes.length).map((r) => r.nameWithOwner);
    if (truncated.length) warnings.push(`以下 repo 超過 30 個開著的 PR，只列最近 30 個：${truncated.join(', ')}`);
    return {
      generatedAt: new Date().toISOString(),
      login: viewer,
      mode,
      warnings: [...new Set(warnings)],
      prs: normalizeRepos(repos),
    };
  }

  const api = { CATEGORIES, extractConditions, normalizeRepos, fetchOpenPrs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PRRadar = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
