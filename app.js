(function () {
  'use strict';

  const { CATEGORIES, fetchOpenPrs } = window.PRRadar;
  const TOKEN_KEY = 'pr-radar-token';
  const MAX_CONDS = 4;
  const WAITING = ['blocked', 'decide', 'review', 'verify', 'fix', 'ready'];
  const COND_KINDS = [
    { key: 'blockers', label: '合併前必做', cls: 'c-block' },
    { key: 'decisions', label: '待你決定', cls: 'c-decide' },
    { key: 'review', label: '待審查', cls: 'c-review' },
    { key: 'unverified', label: '未驗證', cls: 'c-verify' },
    { key: 'todos', label: '未勾選', cls: 'c-todo' },
  ];

  const $ = (id) => document.getElementById(id);
  const state = { data: null, filter: '', repo: '', hideBot: true, category: '' };

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function daysAgo(iso) {
    return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  }

  function ageText(iso) {
    const d = daysAgo(iso);
    if (d <= 0) return '今天';
    if (d === 1) return '昨天';
    return `${d} 天前`;
  }

  function formatTime(iso) {
    return new Date(iso).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function badges(pr) {
    const out = [];
    if (pr.draft) out.push(el('span', { class: 'badge b-draft' }, '草稿'));
    if (pr.private) out.push(el('span', { class: 'badge b-private' }, '私有'));
    if (pr.mergeable === 'CONFLICTING') out.push(el('span', { class: 'badge b-bad' }, '衝突'));
    if (pr.checks === 'FAILURE' || pr.checks === 'ERROR') out.push(el('span', { class: 'badge b-bad' }, 'CI 失敗'));
    else if (pr.checks === 'SUCCESS') out.push(el('span', { class: 'badge b-ok' }, 'CI 通過'));
    else if (pr.checks === 'PENDING' || pr.checks === 'EXPECTED') out.push(el('span', { class: 'badge b-wait' }, 'CI 執行中'));
    if (pr.reviewDecision === 'CHANGES_REQUESTED') out.push(el('span', { class: 'badge b-bad' }, '要求修改'));
    if (pr.reviewDecision === 'APPROVED') out.push(el('span', { class: 'badge b-ok' }, '已核准'));
    if (daysAgo(pr.updatedAt) > 30) out.push(el('span', { class: 'badge b-stale' }, '超過 30 天沒動'));
    return out;
  }

  function prUrl(pr, n) {
    return `https://github.com/${pr.repo}/pull/${n}`;
  }

  function card(pr) {
    const conds = [];
    if (pr.openDeps.length) {
      conds.push(el('li', { class: 'c-block' },
        el('span', { class: 'kind' }, '依賴'),
        el('span', {}, '先合併 ', ...pr.openDeps.map((n, i) => [i ? '、' : '', el('a', { href: prUrl(pr, n) }, `#${n}`)]))));
    }
    for (const kind of COND_KINDS) {
      for (const text of pr[kind.key]) {
        conds.push(el('li', { class: kind.cls }, el('span', { class: 'kind' }, kind.label), el('span', {}, text)));
      }
    }
    const repoName = pr.repo.split('/')[1];
    const shown = conds.length > MAX_CONDS ? conds.slice(0, MAX_CONDS - 1) : conds;
    const rest = conds.slice(shown.length);
    return el('article', { class: `card cat-${pr.category}` },
      el('div', { class: 'card-head' },
        el('a', { class: 'repo', href: pr.repoUrl }, repoName),
        el('a', { class: 'num', href: pr.url }, `#${pr.number}`),
        el('a', { class: 'title', href: pr.url }, pr.title)),
      el('div', { class: 'card-meta' }, ...badges(pr), el('span', { class: 'age' }, `更新 ${ageText(pr.updatedAt)}`)),
      shown.length ? el('ul', { class: 'conds' }, shown) : null,
      rest.length ? el('details', { class: 'more' }, el('summary', {}, `還有 ${rest.length} 項`), el('ul', { class: 'conds' }, rest)) : null);
  }

  function matches(pr) {
    if (state.hideBot && pr.category === 'bot') return false;
    if (state.repo && pr.repo !== state.repo) return false;
    if (state.category && pr.category !== state.category) return false;
    if (!state.filter) return true;
    const hay = [pr.repo, pr.title, `#${pr.number}`, ...pr.blockers, ...pr.decisions, ...pr.review, ...pr.unverified, ...pr.todos].join('\n').toLowerCase();
    return hay.includes(state.filter);
  }

  function renderSummary(prs) {
    const box = $('summary');
    box.replaceChildren();
    const visible = prs.filter((p) => !(state.hideBot && p.category === 'bot') && (!state.repo || p.repo === state.repo));
    const waiting = visible.filter((p) => WAITING.includes(p.category)).length;
    box.append(el('div', { class: 'big' }, el('strong', {}, waiting), el('span', {}, '件等你動手')));
    for (const c of CATEGORIES) {
      if (state.hideBot && c.key === 'bot') continue;
      const n = visible.filter((p) => p.category === c.key).length;
      const btn = el('button', { type: 'button', class: `chip cat-${c.key}${state.category === c.key ? ' on' : ''}`, 'aria-pressed': state.category === c.key ? 'true' : 'false', disabled: n === 0 && state.category !== c.key },
        el('strong', {}, n), c.short);
      btn.addEventListener('click', () => {
        state.category = state.category === c.key ? '' : c.key;
        render();
      });
      box.append(btn);
    }
  }

  function renderList(prs) {
    const list = $('list');
    list.replaceChildren();
    const shown = prs.filter(matches);
    if (!shown.length) {
      list.append(el('p', { class: 'empty' }, '沒有符合條件的 PR。'));
      return;
    }
    for (const c of CATEGORIES) {
      const group = shown.filter((p) => p.category === c.key);
      if (!group.length) continue;
      list.append(el('section', { class: 'group' },
        el('h2', { class: `cat-${c.key}` }, c.label, el('span', { class: 'count' }, group.length)),
        group.map(card)));
    }
  }

  function renderRepoOptions(prs) {
    const select = $('repo');
    const current = state.repo;
    const repos = [...new Set(prs.map((p) => p.repo))].sort((a, b) => a.localeCompare(b));
    select.replaceChildren(el('option', { value: '' }, `全部 repo（${repos.length}）`),
      ...repos.map((r) => el('option', { value: r, selected: r === current }, r.split('/')[1])));
  }

  function render() {
    const { data } = state;
    if (!data) return;
    renderSummary(data.prs);
    renderList(data.prs);
  }

  function setData(data, sourceText) {
    state.data = data;
    $('meta').textContent = `資料時間 ${formatTime(data.generatedAt)}・共 ${data.prs.length} 個開著的 PR`;
    $('source').textContent = sourceText;
    const warn = $('warnings');
    warn.hidden = !data.warnings.length;
    warn.replaceChildren(...data.warnings.map((w) => el('p', {}, w)));
    renderRepoOptions(data.prs);
    render();
  }

  async function loadPublic() {
    const res = await fetch(`data.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`data.json ${res.status}`);
    const data = await res.json();
    setData(data, `只含公開 repo（GitHub Actions 每小時更新）。私有 repo 需要 token。`);
  }

  async function loadWithToken(token) {
    $('meta').textContent = '用 token 向 GitHub 讀取中…';
    const data = await fetchOpenPrs({ token, mode: 'viewer', fetchFn: window.fetch.bind(window) });
    setData(data, `即時資料：${data.login} 擁有的全部 repo（含私有），只顯示在這台電腦。`);
  }

  function showError(err) {
    $('meta').textContent = `載入失敗：${err.message}`;
  }

  function bindUi() {
    $('q').addEventListener('input', (e) => { state.filter = e.target.value.trim().toLowerCase(); render(); });
    $('repo').addEventListener('change', (e) => { state.repo = e.target.value; render(); });
    $('hide-bot').addEventListener('change', (e) => { state.hideBot = e.target.checked; if (state.category === 'bot') state.category = ''; render(); });
    $('token-toggle').addEventListener('click', () => { $('token-form').hidden = !$('token-form').hidden; });
    $('token-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const token = $('token-input').value.trim();
      if (!token) return;
      localStorage.setItem(TOKEN_KEY, token);
      $('token-input').value = '';
      $('token-form').hidden = true;
      loadWithToken(token).catch(showError);
    });
    $('token-clear').addEventListener('click', () => {
      localStorage.removeItem(TOKEN_KEY);
      $('token-input').value = '';
      $('token-form').hidden = true;
      loadPublic().catch(showError);
    });
  }

  bindUi();
  const saved = localStorage.getItem(TOKEN_KEY);
  (saved ? loadWithToken(saved) : loadPublic()).catch(showError);
})();
