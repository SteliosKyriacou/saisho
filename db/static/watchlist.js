/* /watchlist — trials we are following, their scores, readouts and news.
 *
 * The table is the roster; the drawer is where a trial accumulates history. A
 * watchlist that cannot record what happened is just a spreadsheet, so adding an
 * outcome and filing a dated link are first-class actions here, not an export.
 */

const $ = (s) => document.querySelector(s);
const fmtInt = (n) => (n === null || n === undefined ? '--' : n.toLocaleString('en-US'));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* Third-party links. Only http(s) becomes an href; anything else degrades to text,
   the same rule the record drawer uses. */
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '');

const STATE = { q: '', status: '', outcome: 'all', sort: 'catalyst', order: 'desc',
                limit: 100, offset: 0, rows: [], counts: {}, total: 0, curveWeb: 'frozen', curveWindow: 'prospective' };

const OUTCOME = {
  success: ['pill--ok', 'Success'], failure: ['pill--bad', 'Failed'],
  mixed: ['pill--warn', 'Mixed'], discontinued: ['pill--bad', 'Discontinued'],
  ongoing: ['pill--muted', 'Ongoing'],
};

/* Every median matches SMILES *and* target *and* indication -- the full triple.
   The only fallback is on the DATE axis: where no prediction predates the readout,
   the all-time median for the same triple is shown marked with an asterisk. A
   median over three records is not the same claim as one over three hundred, so
   the count always travels with the number. */
function scoreCell(v, n, fallback, fn) {
  if (v !== null && v !== undefined) {
    return `${Number(v).toFixed(1)}<div class="chart-sub">n=${fmtInt(n)}</div>`;
  }
  if (fallback !== null && fallback !== undefined) {
    return `<span class="chart-sub" title="No prediction for this SMILES, target and indication predates the readout. This is the median over the same three, across all dates — including predictions made after the result was public.">${Number(fallback).toFixed(1)}*<div class="chart-sub">n=${fmtInt(fn)}, all dates</div></span>`;
  }
  return '<span class="chart-sub">--</span>';
}

/* Did the catalyst land after we first predicted it? Answered against the
   earliest day a period like "2027-Q3" could mean, so a yes is the conservative
   reading. The two failure modes are kept distinct: no prediction at all is not
   the same as a catalyst date we could not parse. */
const CATALYST = {
  yes: ['pill--ok', 'Yes', 'the catalyst falls after our earliest unfrozen prediction'],
  no: ['pill--muted', 'No', 'the catalyst predates our earliest unfrozen prediction'],
  'no prediction': ['pill--muted', 'none', 'no unfrozen prediction for this trial'],
  'catalyst date unclear': ['pill--warn', 'unclear', 'the catalyst cell is not a date we can read'],
};
function catalystCell(r) {
  const v = r.catalyst_after_first_pred;
  const [cls, label, why] = CATALYST[v] || ['pill--muted', v || '--', ''];
  return `<span class="pill ${cls}" title="${esc(why)}">${esc(label)}</span>`;
}

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = `request failed (${r.status})`;
    try {
      const d = (await r.json()).detail;
      // FastAPI returns a validation error as an ARRAY OF OBJECTS, not a string.
      // Assigning it straight into the message rendered a useful 422 as the
      // literal text "[object Object]", which hid a plain routing fault.
      if (typeof d === 'string' && d) msg = d;
      else if (Array.isArray(d) && d.length) {
        msg = d.map((x) => [(x.loc || []).join('.'), x.msg].filter(Boolean).join(': '))
               .join('; ') + ` (${r.status})`;
      } else if (d) msg = JSON.stringify(d) + ` (${r.status})`;
    } catch (e) { /* no JSON body; keep the status line */ }
    throw new Error(msg);
  }
  return r.json();
}

async function load() {
  try {
    const p = new URLSearchParams({ q: STATE.q, status: STATE.status, outcome: STATE.outcome,
                                    sort: STATE.sort, order: STATE.order,
                                    limit: STATE.limit, offset: STATE.offset });
    const d = await api('/api/watchlist?' + p.toString());
    STATE.rows = d.rows; STATE.counts = d.counts; STATE.total = d.total;
    $('#error-slot').innerHTML = '';
    render();
  } catch (e) {
    $('#error-slot').innerHTML = `<div class="banner banner--error">${esc(e.message)}</div>`;
  }
}

function render() {
  const c = STATE.counts;
  $('#summary').textContent =
    `${fmtInt(STATE.total)} of ${fmtInt(c.total)} trials shown`;

  $('#stat-row').innerHTML = [
    { label: 'Tracked', value: fmtInt(c.total), sub: 'trials on the watchlist' },
    { label: 'Read out', value: fmtInt(c.decided), sub: 'have a recorded outcome' },
    { label: 'Pending', value: fmtInt(c.total - c.decided), sub: 'still waiting' },
    { label: 'News filed', value: fmtInt(c.news), sub: 'dated links across all trials' },
  ].map((x) => `<div class="stat-tile"><div class="label">${esc(x.label)}</div>
      <div class="value">${x.value}</div><div class="sub">${esc(x.sub)}</div></div>`).join('');

  const sel = $('#f-status');
  if (sel.options.length <= 1) {
    Object.keys(c.by_status || {}).forEach((s) => {
      const o = document.createElement('option');
      o.value = s; o.textContent = `${s} (${c.by_status[s]})`;
      sel.appendChild(o);
    });
  }

  $('#wl-body').innerHTML = STATE.rows.map((r) => {
    const [ocls, olabel] = OUTCOME[r.latest_outcome] || ['pill--muted', ''];
    return `<tr data-id="${r.id}">
      <td class="lb-drug" title="${esc(r.smiles || '')}">${esc(r.name || '--')}
        ${r.brand ? `<div class="chart-sub">${esc(r.brand)}</div>` : ''}</td>
      <td><span class="truncate" title="${esc(r.target || '')}">${esc(r.target || '--')}</span></td>
      <td><span class="truncate" title="${esc(r.indication || '')}">${esc(r.indication || '--')}</span></td>
      <td><span class="truncate" title="${esc(r.status || '')}">${esc(r.status || '--')}</span></td>
      <td class="mono">${esc(r.catalyst_date || '--')}</td>
      <td class="num">${scoreCell(r.score_frozen, r.n_frozen, r.score_frozen_all, r.n_frozen_all)}</td>
      <td class="num">${scoreCell(r.score_unfrozen, r.n_unfrozen, r.score_unfrozen_all, r.n_unfrozen_all)}</td>
      <td class="mono">${esc(r.first_pred_unfrozen || '')
        || '<span class="chart-sub">--</span>'}</td>
      <td class="mono">${esc(r.last_pred_unfrozen || '')
        || '<span class="chart-sub">--</span>'}</td>
      <td>${catalystCell(r)}</td>
      <td>${r.latest_outcome ? `<span class="pill ${ocls}">${esc(olabel)}</span>
            ${r.latest_outcome_date ? `<div class="chart-sub">${esc(r.latest_outcome_date)}</div>` : ''}`
          : '<span class="chart-sub">pending</span>'}</td>
      <td class="num">${r.n_news ? fmtInt(r.n_news) : '<span class="chart-sub">--</span>'}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="9" class="empty">Nothing matches this filter.</td></tr>`;

  document.querySelectorAll('#wl-body tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => openDrawer(Number(tr.dataset.id)));
  });

  /* The arrow is written into its own span, never into the <th>: setting
     textContent on the header would replace its children and wipe the
     "median, calibrated" and "unfrozen runs" qualifiers above the label. */
  document.querySelectorAll('th.sortable').forEach((th) => {
    const a = th.querySelector('.th-arrow');
    if (a) a.textContent = STATE.sort === th.dataset.sort
      ? (STATE.order === 'asc' ? ' \u25b2' : ' \u25bc') : '';
    th.setAttribute('aria-sort', STATE.sort === th.dataset.sort
      ? (STATE.order === 'asc' ? 'ascending' : 'descending') : 'none');
  });

  const pages = Math.ceil(STATE.total / STATE.limit) || 1;
  const page = Math.floor(STATE.offset / STATE.limit) + 1;
  $('#pager').innerHTML = STATE.total > STATE.limit
    ? `<button class="btn btn--secondary" id="prev" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
       <span class="chart-sub">page ${page} of ${pages}</span>
       <button class="btn btn--secondary" id="next" ${page >= pages ? 'disabled' : ''}>Next →</button>`
    : '';
  if ($('#prev')) $('#prev').onclick = () => { STATE.offset -= STATE.limit; load(); };
  if ($('#next')) $('#next').onclick = () => { STATE.offset += STATE.limit; load(); };
}

/* ------------------------------------------------------------------- drawer */
async function openDrawer(id) {
  const slot = $('#drawer-slot');
  slot.innerHTML = `<div class="drawer-backdrop"><div class="drawer"><p class="chart-sub">Loading…</p></div></div>`;
  let d;
  try { d = await api('/api/watchlist/' + id); }
  catch (e) { slot.innerHTML = `<div class="drawer-backdrop"><div class="drawer">
      <div class="banner banner--error">${esc(e.message)}</div></div></div>`; return; }
  const t = d.trial;
  const explorer = t.smiles
    ? `${window.DB_BASE || ''}/?smiles=${encodeURIComponent(t.smiles)}&smiles_mode=molecule` +
      (t.target ? `&target=${encodeURIComponent(t.target.slice(0, 40))}` : '') +
      (t.indication ? `&indication=${encodeURIComponent(t.indication.slice(0, 40))}` : '')
    : '';

  slot.innerHTML = `<div class="drawer-backdrop"><div class="drawer">
    <div class="drawer-head">
      <div>
        <h2>${esc(t.name || '--')}</h2>
        <div class="chart-sub">${esc(t.brand || '')}${t.brand ? ' · ' : ''}${esc(t.status || '')}</div>
      </div>
      <button class="close-btn" id="drawer-close" aria-label="Close">×</button>
    </div>

    <div class="section-title">Clinical Risk Score</div>
    <dl class="kv" style="margin-bottom:var(--space-5)">
      <dt>Frozen (web off)</dt><dd>${scoreCell(t.score_frozen, t.n_frozen, t.score_frozen_all, t.n_frozen_all)}</dd>
      <dt>Unfrozen (web on)</dt><dd>${scoreCell(t.score_unfrozen, t.n_unfrozen, t.score_unfrozen_all, t.n_unfrozen_all)}</dd>
      <dt>Predicted (unfrozen)</dt><dd class="mono">${esc(t.first_pred_unfrozen || '--')} → ${esc(t.last_pred_unfrozen || '--')}
        <span class="chart-sub">catalyst after our first prediction: ${esc(t.catalyst_after_first_pred || '--')}</span></dd>
      <dt>Predicted (frozen)</dt><dd class="mono">${esc(t.first_pred_frozen || '--')} → ${esc(t.last_pred_frozen || '--')}</dd>
      <dt>Scored</dt><dd class="chart-sub">${esc((t.scored_at || '').slice(0, 19) || '--')} · median over archive records matching this SMILES, target <i>and</i> indication, timestamped before ${esc(t.reveal_date || 'the readout')}</dd>
      ${t.csv_score_frozen ? `<dt>Imported sheet said</dt><dd class="chart-sub">${esc(t.csv_score_frozen)} frozen / ${esc(t.csv_score_unfrozen || '--')} unfrozen</dd>` : ''}
    </dl>

    <div class="section-title">Programme</div>
    <dl class="kv" style="margin-bottom:var(--space-5)">
      <dt>SMILES</dt><dd class="mono" style="overflow-wrap:anywhere">${esc(t.smiles || '--')}</dd>
      <dt>Target / Class</dt><dd>${esc(t.target || '--')}</dd>
      <dt>Indication</dt><dd>${esc(t.indication || '--')}</dd>
      <dt>Route</dt><dd>${esc(t.route || '--')}</dd>
      <dt>Highest phase</dt><dd>${esc(t.highest_phase || '--')}</dd>
      <dt>Catalyst</dt><dd>${esc(t.catalyst_date || '--')}</dd>
      <dt>Ever approved</dt><dd>${esc(t.ever_approved || '--')}</dd>
    </dl>
    ${explorer ? `<a class="btn" href="${esc(explorer)}">Open in explorer ↗</a>` : ''}

    <div class="section-title" style="margin-top:var(--space-6)">Readouts</div>
    ${d.outcomes.length ? d.outcomes.map((o) => {
      const [cls, lab] = OUTCOME[o.outcome] || ['pill--muted', o.outcome];
      const u = safeUrl(o.source_url);
      return `<div class="wl-outcome" data-oid="${o.id}">
        <div class="wl-outcome__view">
          <span class="pill ${cls}">${esc(lab)}</span>
          <span class="mono chart-sub">${esc(o.readout_date || 'undated')}</span>
          ${o.summary ? `<span>${esc(o.summary)}</span>` : ''}
          ${u ? `<a class="lb-nct" href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">source ↗</a>` : ''}
          ${o.origin === 'import' ? '<span class="chart-sub">from the watchlist sheet</span>'
                                  : '<span class="chart-sub">edited here</span>'}
          <button type="button" class="btn btn--secondary btn--sm" data-edit="${o.id}">Change</button>
          <button type="button" class="btn btn--secondary btn--sm" data-del="${o.id}">Delete</button>
        </div>
        <form class="wl-form wl-outcome__edit" data-oid="${o.id}" hidden>
          <select name="outcome">
            ${Object.keys(OUTCOME).map((k) =>
              `<option value="${k}" ${k === o.outcome ? 'selected' : ''}>${esc(OUTCOME[k][1])}</option>`).join('')}
          </select>
          <input type="date" name="readout_date" value="${esc((o.readout_date || '').slice(0, 10))}">
          <input type="text" name="summary" value="${esc(o.summary || '')}" placeholder="what happened">
          <input type="url" name="source_url" value="${esc(o.source_url || '')}" placeholder="https://source">
          <button class="btn" type="submit">Save</button>
          <button type="button" class="btn btn--secondary" data-cancel="${o.id}">Cancel</button>
        </form>
      </div>`;
    }).join('') : '<div class="chart-sub">No readout recorded yet.</div>'}

    <form id="outcome-form" class="wl-form">
      <select name="outcome" required>
        <option value="">Record a readout…</option>
        <option value="success">Success</option><option value="failure">Failure</option>
        <option value="mixed">Mixed</option><option value="discontinued">Discontinued</option>
        <option value="ongoing">Ongoing</option>
      </select>
      <input type="date" name="readout_date" title="When the result became public">
      <input type="text" name="summary" placeholder="what happened">
      <input type="url" name="source_url" placeholder="https://source">
      <button class="btn" type="submit">Save readout</button>
    </form>

    <div class="section-title" style="margin-top:var(--space-6)">News <span class="chart-sub">(${d.news.length})</span></div>
    ${d.news.length ? `<ul class="ref-list">${d.news.map((n) => {
      const u = safeUrl(n.url);
      const title = esc(n.title || n.url || '(untitled)');
      return `<li><span class="mono chart-sub">${esc(n.published_date || 'undated')}</span> —
        ${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${title}</a>` : title}
        ${n.note ? `<div class="chart-sub">${esc(n.note)}</div>` : ''}</li>`;
    }).join('')}</ul>` : '<div class="chart-sub">Nothing filed yet.</div>'}

    <form id="news-form" class="wl-form">
      <input type="date" name="published_date" title="When the information was published">
      <input type="text" name="title" placeholder="headline">
      <input type="url" name="url" placeholder="https://link">
      <button class="btn" type="submit">File link</button>
    </form>
  </div></div>`;

  slot.querySelector('.drawer-backdrop').addEventListener('click', (e) => {
    if (e.target.classList.contains('drawer-backdrop')) slot.innerHTML = '';
  });
  $('#drawer-close').onclick = () => { slot.innerHTML = ''; };

  $('#outcome-form').onsubmit = (e) => submitForm(e, `/api/watchlist/${id}/outcome`, id);
  $('#news-form').onsubmit = (e) => submitForm(e, `/api/watchlist/${id}/news`, id);

  /* Change / Cancel toggle one readout between its read view and its edit form;
     Save PATCHes only the fields in that form, so correcting a date leaves the
     summary alone. */
  slot.querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = () => {
      const row = b.closest('.wl-outcome');
      row.querySelector('.wl-outcome__view').hidden = true;
      row.querySelector('.wl-outcome__edit').hidden = false;
    };
  });
  slot.querySelectorAll('[data-cancel]').forEach((b) => {
    b.onclick = () => {
      const row = b.closest('.wl-outcome');
      row.querySelector('.wl-outcome__edit').hidden = true;
      row.querySelector('.wl-outcome__view').hidden = false;
    };
  });
  slot.querySelectorAll('.wl-outcome__edit').forEach((f) => {
    f.onsubmit = (e) => submitForm(e, `/api/watchlist/outcome/${f.dataset.oid}`, id, 'PATCH');
  });
  slot.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      /* The viewer frame suppresses confirm(), and a silent delete is worse than
         an extra click, so the button asks for itself. */
      if (b.dataset.armed !== '1') {
        b.dataset.armed = '1';
        b.textContent = 'Really delete?';
        setTimeout(() => { b.dataset.armed = '0'; b.textContent = 'Delete'; }, 4000);
        return;
      }
      b.disabled = true;
      try {
        await api(`/api/watchlist/outcome/${b.dataset.del}`, { method: 'DELETE' });
        await openDrawer(id);
        load();
      } catch (err) {
        b.disabled = false;
        $('#error-slot').innerHTML = `<div class="banner banner--error">${esc(err.message)}</div>`;
      }
    };
  });
}

async function submitForm(e, url, id, method) {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target).entries());
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  try {
    await api(url, { method: method || 'POST', headers: { 'Content-Type': 'application/json' },
                     body: JSON.stringify(body) });
    await openDrawer(id);   // reload so the new entry is visible, not assumed
    load();
  } catch (err) {
    btn.disabled = false;
    e.target.insertAdjacentHTML('afterend',
      `<div class="banner banner--error">${esc(err.message)}</div>`);
  }
}

/* --------------------------------------------------------------- add a trial */
function openAdd() {
  const slot = $('#drawer-slot');
  slot.innerHTML = `<div class="drawer-backdrop"><div class="drawer">
    <div class="drawer-head"><div><h2>Add a trial</h2>
      <div class="chart-sub">It is scored against the archive as soon as it is saved.</div></div>
      <button class="close-btn" id="drawer-close" aria-label="Close">×</button></div>
    <form id="add-form" class="wl-form wl-form--stack">
      <label>Name <input type="text" name="name" required></label>
      <label>Brand / dev code <input type="text" name="brand"></label>
      <label>SMILES <input type="text" name="smiles" placeholder="needed for a score"></label>
      <label>Target / class <input type="text" name="target"></label>
      <label>Indication <input type="text" name="indication"></label>
      <label>Route <input type="text" name="route"></label>
      <label>Highest phase <input type="text" name="highest_phase"></label>
      <label>Status <input type="text" name="status" placeholder="Active - watching"></label>
      <label>Catalyst date <input type="text" name="catalyst_date" placeholder="2027-Q1 or 2027-03-01"></label>
      <label>Event <input type="text" name="event"></label>
      <label>Source URL <input type="url" name="source_url"></label>
      <button class="btn" type="submit">Add to watchlist</button>
    </form>
  </div></div>`;
  slot.querySelector('.drawer-backdrop').addEventListener('click', (e) => {
    if (e.target.classList.contains('drawer-backdrop')) slot.innerHTML = '';
  });
  $('#drawer-close').onclick = () => { slot.innerHTML = ''; };
  $('#add-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const res = await api('/api/watchlist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body) });
      slot.innerHTML = '';
      await load();
      if (res.note) {
        $('#error-slot').innerHTML = `<div class="banner">${esc(res.note)}</div>`;
      }
      openDrawer(res.id);
    } catch (err) {
      btn.disabled = false;
      e.target.insertAdjacentHTML('afterend',
        `<div class="banner banner--error">${esc(err.message)}</div>`);
    }
  };
}

/* --------------------------------------------------------------------- wiring */
let qTimer = null;
$('#f-q').addEventListener('input', (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { STATE.q = e.target.value.trim(); STATE.offset = 0; load(); }, 250);
});
$('#f-status').addEventListener('change', (e) => {
  STATE.status = e.target.value; STATE.offset = 0; load();
});
document.querySelectorAll('#outcome-seg button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#outcome-seg button').forEach((o) =>
      o.setAttribute('aria-pressed', String(o === b)));
    STATE.outcome = b.dataset.outcome; STATE.offset = 0; load();
  });
});
/* Click a header to sort by it. A fresh column starts descending, because the
   first question of a score or a date column is almost always "which are the
   biggest / most recent"; clicking the active column flips direction. */
document.querySelectorAll('th.sortable').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.sort;
    if (STATE.sort === key) {
      STATE.order = STATE.order === 'asc' ? 'desc' : 'asc';
    } else {
      STATE.sort = key;
      STATE.order = key === 'name' ? 'asc' : 'desc';
    }
    STATE.offset = 0;
    load();
  });
});

$('#add-btn').onclick = openAdd;
$('#rescore-btn').onclick = async (e) => {
  e.target.disabled = true;
  const was = e.target.textContent;
  e.target.textContent = 'Rescoring…';
  try {
    const r = await api('/api/watchlist/rescore', { method: 'POST' });
    $('#error-slot').innerHTML = `<div class="banner">Rescored ${fmtInt(r.scored)} trials against the current archive.</div>`;
    await load();
  } catch (err) {
    $('#error-slot').innerHTML = `<div class="banner banner--error">${esc(err.message)}</div>`;
  }
  e.target.disabled = false; e.target.textContent = was;
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#drawer-slot').innerHTML = '';
});

/* ------------------------------------------------------------------- curves */
async function loadCurves() {
  try {
    const d = await api('/api/watchlist/curves?web=' + STATE.curveWeb +
                        '&window=' + STATE.curveWindow);
    const c = d.curves;
    $('#curve-meta').innerHTML =
      `<b>${fmtInt(d.n)}</b> trials scored — ${fmtInt(d.n_success)} approved, ` +
      `${fmtInt(d.n_failure)} failed · ${fmtInt(d.n_pending)} still running and ` +
      `${fmtInt(d.n_mixed)} mixed are excluded` +

      (d.n_unscored ? ` · <b>${fmtInt(d.n_unscored)} dropped</b> for having no qualifying prediction` : '');

    /* A tiny set produces impressive-looking AUCs that mean very little. The
       archive starts 2026-07-24 and most of these readouts predate it, so the
       prospective window is thin by construction -- say so next to the number
       rather than letting three decimal places imply precision. */
    $('#curve-warn').innerHTML = (d.window === 'prospective' && d.n < 25)
      ? `<div class="banner banner--error">Only <b>${fmtInt(d.n)}</b> trials have a prediction
         predating their readout, because the archive begins 2026-07-24 and
         ${fmtInt(d.n_unscored)} of these trials read out before our first prediction of them.
         Curves on ${fmtInt(d.n)} points are indicative at best — switch to
         <b>All predictions</b> for the larger set, remembering those include predictions
         made after the result was already public.</div>`
      : '';

    drawCalibration($('#chart-calib'), d.bins);

    drawViolin($('#chart-violin'), [
      { label: 'Approved', color: 'var(--outcome-success)',
        points: d.points.filter((p) => p.success) },
      { label: 'Failed', color: 'var(--outcome-failure)',
        points: d.points.filter((p) => !p.success) },
    ], { onPick: (p) => openDrawer(p.id) });

    for (const id of ['#chart-roc', '#chart-pr']) {
      $(id).querySelectorAll('svg').forEach((n) => n.remove());
    }
    if (!c) {
      const msg = 'Needs both outcomes present; this selection has only one.';
      $('#roc-sub').textContent = msg; $('#pr-sub').textContent = msg;
      return;
    }
    $('#roc-sub').innerHTML = `AUC <b>${c.roc_auc.toFixed(3)}</b> · ` +
      `${fmtInt(c.n_pos)} approved vs ${fmtInt(c.n_neg)} failed · 0.5 would be a coin flip`;
    const base = c.n_pos / (c.n_pos + c.n_neg);
    $('#pr-sub').innerHTML = `AUC <b>${c.pr_auc.toFixed(3)}</b> · ` +
      `read against the ${base.toFixed(3)} prevalence baseline, not 0.5`;
    drawCurve($('#chart-roc'), c.roc, {
      reference: 'diagonal', xLabel: 'false positive rate', yLabel: 'true positive rate',
      tip: (p) => `TPR ${p.y.toFixed(3)}<br>FPR ${p.x.toFixed(3)}` });
    drawCurve($('#chart-pr'), c.pr, {
      reference: base, xLabel: 'recall', yLabel: 'precision',
      tip: (p) => `precision ${p.y.toFixed(3)}<br>recall ${p.x.toFixed(3)}` });
  } catch (e) {
    $('#curve-meta').innerHTML = `<span class="banner banner--error">${esc(e.message)}</span>`;
  }
}

document.querySelectorAll('#curve-window-seg button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#curve-window-seg button').forEach((o) =>
      o.setAttribute('aria-pressed', String(o === b)));
    STATE.curveWindow = b.dataset.window;
    loadCurves();
  });
});

document.querySelectorAll('#curve-web-seg button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#curve-web-seg button').forEach((o) =>
      o.setAttribute('aria-pressed', String(o === b)));
    STATE.curveWeb = b.dataset.web;
    loadCurves();
  });
});

(window.authReady || Promise.resolve()).then(() => { load(); loadCurves(); });
