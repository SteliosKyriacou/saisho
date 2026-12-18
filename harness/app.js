/* SAISHO Harness web front end.
 *
 * Static page; every call goes to window.HARNESS_API ('' when the harness
 * server serves this page itself, https://api.saisho.ai/harness on
 * www.saisho.ai) with the AlphaForge API key in the X-API-Key header. The key
 * is kept under the same localStorage name as the other AlphaForge pages, so
 * signing in on one signs in on all of them.
 *
 * Routes (hash, so GitHub Pages needs no fallback):  #/new   #/c/<chat id>
 */
(function () {
  'use strict';
  const STORE = 'alphaforge_api_key';
  const API = (window.HARNESS_API || '').replace(/\/+$/, '');
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  let apiKey = null;
  try { apiKey = localStorage.getItem(STORE); } catch (e) { /* private mode */ }

  const state = {
    me: null, chats: [], chatId: null, lastSeq: 0, running: false, pending: null,
    poll: null, chatsPoll: null, toolsBlock: null, agents: {},
  };

  // ------------------------------------------------------------------ api
  class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

  async function api(path, opts = {}) {
    const headers = Object.assign({ 'X-API-Key': apiKey || '' }, opts.headers || {});
    let body = opts.body;
    if (body && !(body instanceof Blob) && typeof body !== 'string') {
      body = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(API + path, { method: opts.method || 'GET', headers, body });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).detail || msg; } catch (e) { /* not json */ }
      if (res.status === 401 || (res.status === 403 && path === '/api/me')) showGate(msg);
      throw new ApiError(res.status, msg);
    }
    if (opts.raw) return res;
    return res.json();
  }

  // ------------------------------------------------------------------ gate
  function showGate(msg) {
    $('#app').hidden = true;
    $('#gate').hidden = false;
    $('#gate-error').textContent = msg && apiKey ? msg : '';
    $('#gate-key').focus();
  }

  $('#gate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    apiKey = $('#gate-key').value.trim();
    try { localStorage.setItem(STORE, apiKey); } catch (err) { /* session only */ }
    boot();
  });

  $('#sign-out').addEventListener('click', () => {
    try { localStorage.removeItem(STORE); } catch (e) { /* ignore */ }
    apiKey = null;
    stopPolling();
    $('#gate-key').value = '';
    showGate();
  });

  async function boot() {
    if (!apiKey) return showGate();
    try {
      state.me = await api('/api/me');
    } catch (e) {
      return showGate(e.message);
    }
    $('#gate').hidden = true;
    $('#app').hidden = false;
    state.me.agents.forEach((a, i) => { state.agents[a.key] = Object.assign({ i }, a); });
    $('#user-name').textContent = state.me.owner;
    $('#user-avatar').textContent = initials(state.me.owner);
    $('#user-backend').textContent = state.me.backend;
    $('#user-backend').title = state.me.backend;
    setupNewForm();
    await loadChats();
    clearInterval(state.chatsPoll);
    state.chatsPoll = setInterval(loadChats, 20000);
    route();
  }

  // ------------------------------------------------------------------ helpers
  function initials(name) {
    return (name || '?').split(/[\s_-]+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  }
  const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#65a30d', '#dc2626'];
  function agentColor(key) {
    if (key === 'overseer') return '#52525b';
    const a = state.agents[key];
    if (a) return COLORS[a.i % COLORS.length];
    let h = 0; for (const c of key || '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return COLORS[h % COLORS.length];
  }
  function agentLabel(key, fallback) {
    if (key === 'overseer') return 'Overseer';
    return (state.agents[key] && state.agents[key].name) || fallback || key;
  }
  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v);
    }
    for (const kid of kids) if (kid) n.append(kid);
    return n;
  }
  function svg(path) {
    const t = document.createElement('template');
    t.innerHTML = `<svg viewBox="0 0 24 24">${path}</svg>`;
    return t.content.firstChild;
  }
  const ICON = {
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
  };
  function md(text, breaks) {
    const html = marked.parse(text || '', { gfm: true, breaks: !!breaks });
    const clean = DOMPurify.sanitize(html);
    const div = el('div', { class: 'md' });
    div.innerHTML = clean;
    div.querySelectorAll('a').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
    return div;
  }
  function fmtSize(n) {
    return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  }
  function toast(msg) { alert(msg); }

  // ------------------------------------------------------------------ sidebar
  async function loadChats() {
    try {
      state.chats = (await api('/api/chats')).chats;
    } catch (e) { return; }
    renderChats();
  }

  function groupOf(iso) {
    if (!iso) return 'Older';
    const d = new Date(iso), now = new Date();
    const day = 86400000;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (d.getTime() >= start) return 'Today';
    if (d.getTime() >= start - day) return 'Yesterday';
    if (d.getTime() >= start - 7 * day) return 'Previous 7 days';
    if (d.getTime() >= start - 30 * day) return 'Previous 30 days';
    return d.toLocaleString(undefined, { month: 'long', year: 'numeric' });
  }

  function renderChats() {
    const q = $('#search').value.trim().toLowerCase();
    const nav = $('#chats');
    nav.textContent = '';
    const list = state.chats.filter(c => !q || (c.title || '').toLowerCase().includes(q));
    if (!list.length) {
      nav.append(el('div', { class: 'chats__empty', text: q ? 'No matching chats.' : 'No chats yet. Start a review.' }));
      return;
    }
    let group = null;
    for (const c of list) {
      const g = groupOf(c.updated);
      if (g !== group) { nav.append(el('div', { class: 'chats__group', text: g })); group = g; }
      const dot = c.running ? el('span', { class: 'dot dot--run', title: 'Running' })
        : c.verdict ? el('span', { class: `dot dot--${c.verdict}`, title: `Risk score ${c.score} · ${c.verdict}` }) : null;
      const title = el('span', { class: 'chat-item__title', text: c.title || 'New chat', title: c.title });
      const item = el('a', { class: 'chat-item' + (c.id === state.chatId ? ' active' : ''), href: `#/c/${c.id}` },
        dot, title,
        el('span', { class: 'chat-item__menu' },
          el('button', { class: 'icon-btn', title: 'Rename', 'aria-label': 'Rename',
            onclick: (e) => { e.preventDefault(); e.stopPropagation(); renameChat(c, title); } }, svg(ICON.edit)),
          el('button', { class: 'icon-btn', title: 'Delete', 'aria-label': 'Delete',
            onclick: (e) => { e.preventDefault(); e.stopPropagation(); deleteChat(c); } }, svg(ICON.trash))));
      nav.append(item);
    }
  }
  $('#search').addEventListener('input', renderChats);

  function renameChat(c, titleEl) {
    const input = el('input', { value: c.title || '' });
    titleEl.textContent = '';
    titleEl.append(input);
    input.focus(); input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true;
      if (save && input.value.trim() !== c.title) {
        try { await api(`/api/chats/${c.id}`, { method: 'PATCH', body: { title: input.value.trim() } }); }
        catch (e) { toast(e.message); }
      }
      await loadChats();
      if (c.id === state.chatId) refreshTitle();
    };
    input.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }

  async function deleteChat(c) {
    if (!confirm(`Delete "${c.title}"? This removes the discussion and every expert's memory of it.`)) return;
    try { await api(`/api/chats/${c.id}`, { method: 'DELETE' }); }
    catch (e) { return toast(e.message); }
    if (c.id === state.chatId) location.hash = '#/new';
    loadChats();
  }

  function refreshTitle() {
    const c = state.chats.find(x => x.id === state.chatId);
    if (c) $('#chat-title').textContent = c.title;
  }

  $('#new-chat').addEventListener('click', () => { location.hash = '#/new'; closeSidebarOnMobile(); });
  $('#brand').addEventListener('click', (e) => { e.preventDefault(); location.hash = '#/new'; });
  $('#collapse').addEventListener('click', () => $('#app').classList.add('collapsed'));
  $('#expand').addEventListener('click', () => $('#app').classList.remove('collapsed'));
  function closeSidebarOnMobile() { if (innerWidth < 760) $('#app').classList.add('collapsed'); }
  if (innerWidth < 760) $('#app').classList.add('collapsed');

  // ------------------------------------------------------------------ routing
  window.addEventListener('hashchange', route);
  function route() {
    const m = location.hash.match(/^#\/c\/([\w-]+)$/);
    stopPolling();
    if (m) openChat(m[1]); else showNew();
    renderChats();
  }

  // ------------------------------------------------------------------ new review
  function setupNewForm() {
    const picks = $('#member-picks');
    picks.textContent = '';
    for (const a of state.me.agents) {
      picks.append(el('label', { title: a.title },
        el('input', { type: 'checkbox', name: 'member', value: a.key, checked: true }),
        el('span', { class: 'dot', style: `background:${agentColor(a.key)}` }), a.name));
    }
    const eff = $('#effort');
    eff.textContent = '';
    for (const e of state.me.efforts) eff.append(el('option', { value: e, text: e, selected: e === 'high' }));
  }

  function showNew() {
    state.chatId = null;
    $('#welcome').hidden = false;
    $('#thread').hidden = true;
    $('#composer-wrap').hidden = true;
    $('#export').hidden = true;
    $('#score-badge').hidden = true;
    $('#chat-title').textContent = '';
    $('#new-error').textContent = '';
    setTimeout(() => $('#new-form [name=smiles]').focus(), 0);
  }

  function formSettings() {
    const f = $('#new-form');
    return {
      members: $$('input[name=member]:checked', f).map(i => i.value),
      effort: f.effort.value, blind: f.blind.checked,
    };
  }

  $('#new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = Object.assign(formSettings(), {
      smiles: f.smiles.value.trim(), target: f.target.value.trim(),
      indication: f.indication.value.trim(), auxiliary: f.auxiliary.value.trim(),
    });
    if (!body.smiles && !(body.target && body.indication)) {
      $('#new-error').textContent = 'Enter a SMILES, or at least a target and an indication.'; return;
    }
    if (body.members.length < 2) { $('#new-error').textContent = 'A review needs at least two experts.'; return; }
    await createChat(body);
    f.reset();
    setupNewForm();
  });

  $('#start-empty').addEventListener('click', () => createChat(Object.assign(formSettings(), { title: '' })));

  async function createChat(body) {
    $('#new-error').textContent = '';
    try {
      const c = await api('/api/chats', { method: 'POST', body });
      await loadChats();
      location.hash = `#/c/${c.id}`;
    } catch (e) {
      $('#new-error').textContent = e.message;
    }
  }

  // ------------------------------------------------------------------ a chat
  async function openChat(id) {
    state.chatId = id;
    state.lastSeq = 0;
    state.toolsBlock = null;
    state.pending = null;
    $('#welcome').hidden = true;
    $('#thread').hidden = false;
    $('#composer-wrap').hidden = false;
    $('#export').hidden = false;
    $('#messages').textContent = '';
    let data;
    try {
      data = await api(`/api/chats/${id}`);
    } catch (e) {
      $('#messages').append(el('div', { class: 'note note--error', text: e.message }));
      return;
    }
    if (state.chatId !== id) return;
    $('#chat-title').textContent = data.title;
    state.pending = data.pending_reconvene;
    if (data.candidate && !data.events.some(e => e.type === 'candidate')) renderCandidate(data.candidate);
    applyLive(data);
    scrollToEnd(true);
    $('#input').focus();
  }

  function applyLive(data) {
    const box = $('#messages');
    const atEnd = nearEnd();
    for (const ev of data.events) {
      if (ev.seq <= state.lastSeq) continue;
      renderEvent(ev, box);
      state.lastSeq = ev.seq;
    }
    if ('pending_reconvene' in data) state.pending = data.pending_reconvene;
    if (data.score) setBadge(data.score);
    if (data.title) $('#chat-title').textContent = data.title;
    const wasRunning = state.running;
    state.running = data.running;
    updateReconveneCards();     // after state.running: the card is live once the run ends
    $('#live').hidden = !data.running;
    $('#stop').hidden = !data.running;
    $('#send').hidden = data.running;
    $('#live-text').textContent = data.waiting && data.waiting.length
      ? 'Waiting for ' + data.waiting.join(', ') : 'Working…';
    $('#live-activity').textContent = data.activity ? '↳ ' + data.activity : '';
    if (atEnd) scrollToEnd();
    if (data.running) schedulePoll(1500);
    else if (wasRunning) { stopPolling(); loadChats(); }
  }

  function setBadge(s) {
    const b = $('#score-badge');
    b.hidden = false;
    b.className = `badge badge--${s.verdict}`;
    b.textContent = `Risk ${s.score} · ${s.verdict}`;
  }

  function schedulePoll(ms) {
    clearTimeout(state.poll);
    const id = state.chatId;
    state.poll = setTimeout(async () => {
      if (state.chatId !== id) return;
      try {
        const data = await api(`/api/chats/${id}/events?after=${state.lastSeq}`);
        if (state.chatId === id) applyLive(data);
      } catch (e) {
        if (state.chatId === id) schedulePoll(5000);
      }
    }, ms);
  }
  function stopPolling() { clearTimeout(state.poll); state.poll = null; }

  function nearEnd() {
    const t = $('#thread');
    return t.scrollHeight - t.scrollTop - t.clientHeight < 160;
  }
  function scrollToEnd(force) {
    const t = $('#thread');
    if (force || nearEnd()) t.scrollTop = t.scrollHeight;
  }

  // ------------------------------------------------------------------ rendering events
  function renderCandidate(c) {
    const dl = el('dl');
    const ideal = !c.smiles;
    const rows = [['SMILES', ideal ? 'none — ideal-molecule assessment' : c.smiles, 'smiles'],
                  ['Target', c.target], ['Indication', c.indication], ['Auxiliary', c.auxiliary]];
    for (const [k, v, cls] of rows) {
      if (!v && k === 'Auxiliary') continue;
      dl.append(el('dt', { text: k }), el('dd', { class: cls || '', text: v || '(not given)' }));
    }
    const note = ideal ? el('p', { class: 'candidate__note' },
      el('strong', { text: 'Ideal-molecule assessment. ' }),
      'No compound was given, so the board grants that chemistry is solved — an optimal, ' +
      'selective molecule with ideal ADME and no chemistry-driven toxicity — and judges the ' +
      'ceiling for this target and indication. Target biology is not granted: on-target ' +
      'toxicity, target validation, the clinical bar and whether such a molecule is attainable ' +
      'are all still scored.') : null;
    $('#messages').append(el('div', { class: 'card candidate' }, dl, note));
  }

  function renderEvent(ev, box) {
    if (ev.type !== 'tool') state.toolsBlock = null;
    switch (ev.type) {
      case 'candidate': return renderCandidate(ev.candidate);
      case 'user': return box.append(userMsg(ev));
      case 'reply': return box.append(replyMsg(ev));
      case 'section': return box.append(el('div', { class: 'section', text: ev.text }));
      case 'tool': return addTool(ev, box);
      case 'info': return box.append(el('div', { class: 'note', text: ev.text }));
      case 'error': return box.append(el('div', { class: 'note note--error', text: ev.text }));
      case 'stances': return box.append(stances(ev));
      case 'outcome': return box.append(el('div', { class: 'outcome ' + (ev.reached ? 'outcome--ok' : 'outcome--no'), text: ev.text }));
      case 'score': return box.append(scoreCard(ev));
      case 'rationale': return box.append(rationaleCard(ev));
      case 'reconvene': return box.append(reconveneCard(ev));
    }
  }

  function userMsg(ev) {
    const to = ev.to ? el('div', { class: 'to', text: 'to ' + agentLabel(ev.to) }) : null;
    return el('div', { class: 'msg msg--user' },
      el('div', {}, to, el('div', { class: 'bubble', text: ev.text })));
  }

  function replyMsg(ev) {
    const key = ev.who || '';
    const name = ev.name || agentLabel(key);
    const body = md(ev.text);
    const wrap = el('div', { class: 'msg__body' },
      el('div', { class: 'msg__name' }, name,
        ev.t ? el('span', { class: 'muted', text: new Date(ev.t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }) : null),
      body);
    const copy = el('button', { class: 'icon-btn', title: 'Copy', 'aria-label': 'Copy',
      onclick: async () => {
        try { await navigator.clipboard.writeText(ev.text); copy.replaceChildren(svg(ICON.check)); setTimeout(() => copy.replaceChildren(svg(ICON.copy)), 1200); }
        catch (e) { /* clipboard blocked */ }
      } }, svg(ICON.copy));
    wrap.append(el('div', { class: 'msg__actions' }, copy));
    const msg = el('div', { class: 'msg' },
      el('div', { class: 'avatar', style: `background:${agentColor(key)}`, text: key === 'overseer' ? 'OV' : initials(name) }),
      wrap);
    // Long replies are clamped with a "Show more", so a consensus round stays scannable.
    requestAnimationFrame(() => {
      if (body.scrollHeight > 420) {
        body.classList.add('clamp');
        const more = el('button', { class: 'more', text: 'Show more', onclick: () => {
          const open = body.classList.toggle('clamp');
          more.textContent = open ? 'Show more' : 'Show less';
        } });
        body.after(more);
      }
    });
    return msg;
  }

  function addTool(ev, box) {
    if (!state.toolsBlock) {
      const ul = el('ul');
      const summary = el('summary');
      const det = el('details', { class: 'tools' }, summary, ul);
      state.toolsBlock = { det, ul, summary, n: 0 };
      box.append(det);
    }
    const b = state.toolsBlock;
    b.n += 1;
    b.summary.textContent = `${b.n} tool call${b.n === 1 ? '' : 's'}`;
    const alias = (state.agents[ev.who] && state.agents[ev.who].alias) || ev.who;
    b.ul.append(el('li', { text: `${alias}: ${ev.text}` }));
  }

  function stances(ev) {
    const box = el('div', { class: 'stances' });
    for (const s of ev.items) {
      const row = el('div', { class: 'stance' },
        el('span', { class: `pill pill--${s.stance}`, text: s.stance }),
        el('span', { class: 'stance__name', text: s.name }),
        s.stance !== 'AGREE' && s.note ? el('span', { class: 'stance__note', text: '— ' + s.note }) : null);
      box.append(row);
      if (s.corrections) {
        const label = s.kind === 'wording' ? 'reworded: ' : 'corrected: ';
        box.append(el('div', { class: 'stance__note', style: 'margin-left:62px',
                               text: label + s.corrections }));
      }
    }
    return box;
  }

  function scoreCard(ev) {
    return el('div', { class: `card score score--${ev.verdict}` },
      el('div', { class: 'score__num' }, String(ev.score), el('small', { text: ev.verdict })),
      el('div', { class: 'score__text', text: ev.text }));
  }

  function rationaleCard(ev) {
    // The drafted text is one line per phase, so keep its line breaks.
    const card = el('div', { class: 'card rationale' },
      el('h4', { text: "The board's agreed rationale" }),
      md(ev.text, true));
    if (ev.items && ev.items.length) {
      const ul = el('ul');
      for (const it of ev.items) ul.append(el('li', {}, el('strong', { text: it.name + ': ' }), it.note));
      card.append(el('details', { class: 'reservations' },
        el('summary', { text: `${ev.items.length} recorded reservation${ev.items.length === 1 ? '' : 's'}` }),
        el('p', { class: 'muted', text: 'Raised during the final check. They change none of the board\u2019s numbers or claims, so they are recorded rather than argued further.' }),
        ul));
    }
    return card;
  }

  function reconveneCard(ev) {
    const card = el('div', { class: 'card reconvene', 'data-point': ev.point },
      el('p', {}, el('strong', { text: 'The Overseer wants to reconvene the board on this point:' })),
      el('p', { text: ev.point }));
    const actions = el('div', { class: 'form__actions' },
      el('button', { class: 'btn btn--primary', text: 'Reconvene the board', onclick: () => answerReconvene(false) }),
      el('button', { class: 'btn', text: 'Not now', onclick: () => answerReconvene(true) }));
    card.append(actions);
    return card;
  }

  function updateReconveneCards() {
    for (const card of $$('.reconvene')) {
      const live = !!state.pending && card.dataset.point === state.pending && !state.running;
      $$('button', card).forEach(b => { b.disabled = !live; });
      card.querySelector('.form__actions').hidden = !live;
    }
  }

  async function answerReconvene(dismiss) {
    try {
      await api(`/api/chats/${state.chatId}/reconvene`, { method: 'POST', body: { dismiss } });
      state.pending = null;
      updateReconveneCards();
      schedulePoll(200);
      loadChats();
    } catch (e) { toast(e.message); }
  }

  // ------------------------------------------------------------------ composer
  const input = $('#input');
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; }
  input.addEventListener('input', () => { autosize(); updateMention(); });

  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || state.running) return;
    $('#send').disabled = true;
    try {
      await api(`/api/chats/${state.chatId}/messages`, { method: 'POST', body: { text } });
      input.value = '';
      autosize();
      hideMention();
      schedulePoll(100);
      loadChats();
    } catch (err) {
      toast(err.message);
    } finally {
      $('#send').disabled = false;
    }
  });

  input.addEventListener('keydown', (e) => {
    if (!$('#mention').hidden) {
      const items = $$('#mention button');
      let i = items.findIndex(b => b.classList.contains('sel'));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        i = (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items.forEach((b, j) => b.classList.toggle('sel', j === i));
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && i >= 0) { e.preventDefault(); items[i].click(); return; }
      if (e.key === 'Escape') { hideMention(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });

  $('#stop').addEventListener('click', async () => {
    try { await api(`/api/chats/${state.chatId}/stop`, { method: 'POST' }); } catch (e) { toast(e.message); }
    $('#live-text').textContent = 'Stopping…';
  });

  $$('.hints button').forEach(b => b.addEventListener('click', () => {
    input.value = b.dataset.insert + input.value.replace(/^(@\S+|\/\S+)\s*/, '');
    input.focus(); autosize(); updateMention();
  }));

  function updateMention() {
    const m = input.value.match(/^@(\S*)$/);
    if (!m) return hideMention();
    const q = m[1].toLowerCase();
    const opts = [{ key: 'all', alias: 'all', name: 'All experts', title: 'every member answers, in parallel' }]
      .concat(state.me.agents)
      .filter(a => a.alias.startsWith(q) || a.key.startsWith(q) || a.name.toLowerCase().startsWith(q));
    const box = $('#mention');
    box.textContent = '';
    if (!opts.length) return hideMention();
    opts.forEach((a, i) => box.append(el('button', { type: 'button', class: i === 0 ? 'sel' : '',
      onclick: () => { input.value = '@' + a.alias + ' '; hideMention(); input.focus(); autosize(); } },
      el('span', { class: 'avatar', style: `background:${a.key === 'all' ? '#52525b' : agentColor(a.key)}`,
        text: a.key === 'all' ? '★' : initials(a.name) }),
      el('span', {}, el('strong', { text: '@' + a.alias }), ' ', el('span', { class: 'muted', text: a.title })))));
    box.hidden = false;
  }
  function hideMention() { $('#mention').hidden = true; }

  $('#export').addEventListener('click', async () => {
    try {
      const res = await api(`/api/chats/${state.chatId}/transcript.md`, { raw: true });
      const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/);
      const url = URL.createObjectURL(await res.blob());
      const a = el('a', { href: url, download: name ? name[1] : 'transcript.md' });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { toast(e.message); }
  });

  // ------------------------------------------------------------------ folder & notes
  const dlg = $('#files-dialog');
  $('#open-files').addEventListener('click', async () => {
    dlg.showModal();
    await loadFiles();
    try { $('#notes').value = (await api('/api/notes')).text; } catch (e) { /* shown on save */ }
    $('#notes-state').textContent = '';
  });

  async function loadFiles() {
    const box = $('#files');
    box.textContent = '';
    let data;
    try { data = await api('/api/files'); } catch (e) { box.append(el('div', { class: 'files__empty', text: e.message })); return; }
    $('#folder-name').textContent = '· ' + data.folder + '/';
    if (!data.files.length) box.append(el('div', { class: 'files__empty', text: 'No files yet. Upload reports, PDFs or assay tables for the experts to read.' }));
    for (const f of data.files) {
      box.append(el('div', { class: 'file' },
        el('span', { class: 'file__path', text: f.path, title: f.path }),
        el('span', { class: 'muted', text: fmtSize(f.size) }),
        el('button', { class: 'icon-btn', title: 'Delete', 'aria-label': 'Delete ' + f.path, onclick: async () => {
          if (!confirm(`Delete ${f.path}?`)) return;
          try { await api('/api/files?path=' + encodeURIComponent(f.path), { method: 'DELETE' }); } catch (e) { toast(e.message); }
          loadFiles();
        } }, svg(ICON.trash))));
    }
  }

  $('#upload').addEventListener('change', async (e) => {
    for (const file of e.target.files) {
      try { await api('/api/files?name=' + encodeURIComponent(file.name), { method: 'PUT', body: file }); }
      catch (err) { toast(`${file.name}: ${err.message}`); }
    }
    e.target.value = '';
    loadFiles();
  });

  $('#save-notes').addEventListener('click', async () => {
    try {
      await api('/api/notes', { method: 'PUT', body: { text: $('#notes').value } });
      $('#notes-state').textContent = 'Saved. New chats get these notes.';
      loadFiles();
    } catch (e) { $('#notes-state').textContent = e.message; }
  });

  boot();
})();
