/* /readouts — trial readouts with a verified structure, matched to the archive.
 *
 * The two columns that matter are Predicted? and Timing. Together they say
 * whether a prediction existed for this molecule and whether it was made before
 * the world knew the answer, which is the only version of the question worth
 * scoring.
 */

const $ = (s) => document.querySelector(s);
const fmtInt = (n) => (n === null || n === undefined ? '--' : n.toLocaleString('en-US'));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATE = { outcome: 'all', timing: 'all', rows: [], counts: {}, polling: null };

const OUTCOME = { success: ['pill--ok', 'Approved'], failure: ['pill--bad', 'Failed'] };
const TIMING = {
  before: ['pill--ok', 'Blind', 'every prediction was made before the data was public'],
  both: ['pill--warn', 'Both sides', 'predictions fall either side of the data becoming public'],
  after: ['pill--muted', 'After', 'the data was already public when predicted'],
  none: ['pill--muted', 'Not predicted', 'this molecule is not in the archive'],
  'n/a': ['pill--muted', 'No readout', 'a new formulation of a long-marketed molecule — there was no result to be blind to'],
};

/* How firmly the first-data date is established. A prediction is only blind
   relative to a date, so the strength of the date is part of the claim. */
const BASIS = {
  'first public data': ['', 'scored against the date the data became public'],
  'outcome record only': ['chart-sub', 'no earlier disclosure found — scored against the outcome record, which may be late'],
  'no readout applies': ['chart-sub', 'long-marketed molecule; no first readout'],
};

function firstDataCell(r) {
  if (!r.first_data_date) {
    return `<span class="chart-sub" title="${esc(r.first_data_note || '')}">not established</span>`;
  }
  const src = (r.first_data_source || '');
  const verified = src.indexOf('sponsor') === 0;
  const body = `<span class="mono">${esc(r.first_data_date)}</span>`;
  const tag = `<div class="chart-sub">${esc(verified ? 'sponsor announcement' : src.replace('ClinicalTrials.gov ', 'registry '))}</div>`;
  const inner = r.first_data_link
    ? `<a class="lb-nct" href="${esc(r.first_data_link)}" target="_blank" rel="noopener noreferrer" title="${esc(r.first_data_note || '')}">${body} ↗</a>`
    : `<span title="${esc(r.first_data_note || '')}">${body}</span>`;
  return inner + tag;
}

/* The explorer URL for one readout. Target and indication are passed as
   substrings, since the archive stores them with extra qualifiers the readout
   does not carry. */
function explorerUrl(r, withContext) {
  const p = new URLSearchParams();
  p.set('smiles', r.archive_smiles || r.smiles);
  p.set('smiles_mode', 'molecule');
  if (withContext && r.archive_target) p.set('target', r.archive_target.slice(0, 40));
  if (withContext && r.archive_indication) p.set('indication', r.archive_indication.slice(0, 40));
  return (window.DB_BASE || '') + '/?' + p.toString();
}

function predictedCell(r) {
  if (!r.predicted) return '<span class="chart-sub">No</span>';
  return `<span class="pill pill--ok">Yes · ${fmtInt(r.n_predictions)}</span>`;
}

const num = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(1));

/* Our earliest timestamp for this molecule, shown beside the two outside dates so
   the three can be read against each other in one line: did we predict it, when,
   and how did that sit relative to the data becoming public. */
function earliestCell(r) {
  if (!r.first_prediction) return '<span class="chart-sub">—</span>';
  const d = String(r.first_prediction).slice(0, 10);
  const lead = (r.first_data_date && d < r.first_data_date)
    ? Math.round((new Date(r.first_data_date) - new Date(d)) / 86400000) : null;
  const note = lead !== null
    ? `<div class="chart-sub">${fmtInt(lead)}d before the data</div>`
    : (r.first_data_date ? '<div class="chart-sub">after the data</div>' : '');
  return `<span class="mono">${esc(d)}</span>${note}`;
}

/* The drawer's full account of the first-data date: the date, what was announced,
   and a link straight to the announcement it came from. */
function firstDataDetail(r) {
  if (!r.first_data_date) {
    return `<span class="chart-sub">not established${r.first_data_note ? ' — ' + esc(r.first_data_note) : ''}</span>`;
  }
  const src = r.first_data_source || '';
  const label = src.indexOf('sponsor') === 0 ? 'sponsor announcement'
              : src.replace('ClinicalTrials.gov ', 'registry ');
  const link = r.first_data_link
    ? `<div style="margin-top:4px"><a class="lb-nct" href="${esc(r.first_data_link)}"
         target="_blank" rel="noopener noreferrer">Read the announcement ↗</a></div>`
    : '';
  return `<span class="mono">${esc(r.first_data_date)}</span>
    <span class="chart-sub"> · ${esc(label)}</span>
    ${r.first_data_note ? `<div class="chart-sub">${esc(r.first_data_note)}</div>` : ''}${link}`;
}

function timingCell(r) {
  const t = r.timing_data || r.timing;
  const [cls, label, why] = TIMING[t] || ['pill--muted', t || '—', ''];
  const basis = BASIS[r.timing_basis] || ['', ''];
  const detail = (r.predicted && t !== 'n/a')
    ? `<div class="chart-sub" style="margin-top:3px">${fmtInt(r.n_before_data)} blind / ${fmtInt(r.n_after_data)} after</div>`
    : '';
  const frozen = r.blind_frozen
    ? `<div style="margin-top:4px"><span class="pill pill--ok" title="The data became public after January 2025, so a web-off run could not have known it">Blind to frozen</span></div>`
    : '';
  return `<span class="pill ${cls}" title="${esc(why)}${basis[1] ? ' — ' + basis[1] : ''}">${esc(label)}</span>${detail}${frozen}`;
}

async function load() {
  try {
    const r = await fetch(`/api/readouts?outcome=${STATE.outcome}&timing=${encodeURIComponent(STATE.timing)}`);
    if (!r.ok) throw new Error((await r.json()).detail || `request failed (${r.status})`);
    const d = await r.json();
    STATE.rows = d.rows;
    STATE.counts = d.counts;
    STATE.lastRun = d.last_run;
    $('#error-slot').innerHTML = '';
    render();
    if (d.refresh && d.refresh.running) pollRefresh();
  } catch (e) {
    $('#error-slot').innerHTML = `<div class="banner banner--error">${esc(e.message)}</div>`;
  }
}

function render() {
  const c = STATE.counts;
  const t = c.by_timing || {};
  const blind = (t.before || 0) + (t.both || 0);
  const lr = STATE.lastRun;
  $('#stat-row').innerHTML = [
    { label: 'Readouts', value: fmtInt(c.total), sub: 'with a verified structure' },
    { label: 'Approved', value: fmtInt((c.by_outcome || {}).success), sub: 'original NDA or BLA' },
    { label: 'Failed', value: fmtInt((c.by_outcome || {}).failure), sub: 'stopped on efficacy or safety' },
    { label: 'Blind readouts', value: fmtInt(blind),
      sub: blind ? `${fmtInt(c.blind_predictions)} predictions made before the data was public`
                 : 'none yet' },
    { label: 'Blind to frozen model', value: fmtInt(c.blind_frozen),
      sub: `data public after Jan 2025 · ${fmtInt(c.blind_frozen_runs)} web-off runs` },
    { label: 'Last checked', value: lr ? (lr.finished_at || '').slice(5, 10) : '—',
      sub: lr ? `${fmtInt(lr.found)} found, ${fmtInt(lr.kept)} kept` : 'never run' },
  ].map((x) => `<div class="stat-tile"><div class="label">${esc(x.label)}</div>
      <div class="value">${x.value}</div><div class="sub">${esc(x.sub)}</div></div>`).join('');

  $('#ro-body').innerHTML = STATE.rows.map((r) => {
    const [ocls, olabel] = OUTCOME[r.outcome] || ['pill--muted', r.outcome];
    return `<tr data-key="${esc(r.key)}">
      <td class="mono">${esc(r.date || '—')}</td>
      <td>${firstDataCell(r)}</td>
      <td>${earliestCell(r)}</td>
      <td class="lb-drug" title="${esc(r.smiles)}">${esc(r.drug || '—')}
        ${r.brand ? `<div class="chart-sub">${esc(r.brand)}</div>` : ''}</td>
      <td><span class="lb-sponsor-name" title="${esc(r.sponsor || '')}">${esc(r.sponsor || '—')}</span></td>
      <td><span class="truncate truncate--wide" title="${esc(r.indication || '')}">${esc(r.indication || '—')}</span></td>
      <td><span class="pill ${ocls}">${esc(olabel)}</span></td>
      <td class="num">${num(r.avg_frozen)}${r.n_frozen ? `<div class="chart-sub">n=${fmtInt(r.n_frozen)}</div>` : ''}</td>
      <td class="num">${num(r.avg_unfrozen)}${r.n_unfrozen ? `<div class="chart-sub">n=${fmtInt(r.n_unfrozen)}</div>` : ''}</td>
      <td>${predictedCell(r)}</td>
      <td>${timingCell(r)}</td>
      <td>${r.link ? `<a class="lb-nct" href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">${esc(r.reference || 'source')} ↗</a>` : '—'}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="12" class="empty">Nothing matches this filter.</td></tr>`;

  document.querySelectorAll('#ro-body tr[data-key]').forEach((tr) => {
    tr.addEventListener('click', () => openDrawer(tr.dataset.key));
  });
}

function openDrawer(key) {
  const r = STATE.rows.find((x) => x.key === key);
  if (!r) return;
  const slot = $('#drawer-slot');
  const [ocls, olabel] = OUTCOME[r.outcome] || ['pill--muted', r.outcome];
  const [tcls, tlabel, twhy] = TIMING[r.timing_data || r.timing] || ['pill--muted', r.timing_data || '—', ''];
  const stats = r.predicted ? `
    <dl class="kv">
      <dt>Predictions</dt><dd>${fmtInt(r.n_predictions)}</dd>
      <dt>Before the data was public</dt><dd>${fmtInt(r.n_before_data)}
        <span class="chart-sub">${esc(BASIS[r.timing_basis] ? BASIS[r.timing_basis][1] : '')}</span></dd>
      <dt>After</dt><dd>${fmtInt(r.n_after_data)}</dd>
      <dt>First predicted</dt><dd>${esc(r.first_prediction || '—')}</dd>
      <dt>Mean Clinical Risk Score, frozen</dt><dd>${num(r.avg_frozen)} <span class="chart-sub">over ${fmtInt(r.n_frozen)} web-off runs</span></dd>
      <dt>Mean Clinical Risk Score, unfrozen</dt><dd>${num(r.avg_unfrozen)} <span class="chart-sub">over ${fmtInt(r.n_unfrozen)} web-on runs</span></dd>
    </dl>
    <div style="margin-top:var(--space-4);display:flex;gap:var(--space-2);flex-wrap:wrap">
      <a class="btn" href="${esc(explorerUrl(r, true))}">Open in explorer ↗</a>
      <a class="btn btn--secondary" href="${esc(explorerUrl(r, false))}">Molecule only ↗</a>
    </div>`
    : `<div class="chart-sub">This molecule does not appear in the archive, so there is nothing to
         compare the readout against.</div>`;

  slot.innerHTML = `<div class="drawer-backdrop"><div class="drawer">
    <div class="drawer-head">
      <div>
        <h2>${esc(r.drug || '—')}</h2>
        <div class="chart-sub">${esc(r.brand || '')}${r.brand ? ' · ' : ''}outcome recorded ${esc(r.date || '—')}</div>
      </div>
      <button class="close-btn" id="drawer-close" aria-label="Close">×</button>
    </div>

    <div style="display:flex;gap:var(--space-2);margin-bottom:var(--space-4);flex-wrap:wrap">
      <span class="pill ${ocls}">${esc(olabel)}</span>
      <span class="pill ${tcls}" title="${esc(twhy)}">${esc(tlabel)}</span>
      ${r.blind_frozen ? `<span class="pill pill--ok" title="The data became public after January 2025, so a web-off run could not have known it whatever its timestamp">Blind to frozen model</span>` : ''}
    </div>

    <div class="section-title">Timeline</div>
    <dl class="kv" style="margin-bottom:var(--space-4)">
      <dt>First data announced</dt><dd>${firstDataDetail(r)}</dd>
      <dt>Our earliest prediction</dt><dd class="mono">${esc((r.first_prediction || '—').slice(0, 10))}</dd>
      <dt>Outcome recorded</dt><dd class="mono">${esc(r.date || '—')}
        <span class="chart-sub">${esc(r.outcome === 'success' ? 'FDA approval letter' : 'registry record')}</span></dd>
    </dl>

    <div class="section-title">Molecule</div>
    <dl class="kv" style="margin-bottom:var(--space-6)">
      <dt>SMILES</dt><dd class="mono">${esc(r.smiles || '—')}</dd>
      <dt>InChIKey</dt><dd class="mono">${esc(r.inchikey || '—')}</dd>
      <dt>Target</dt><dd>${esc(r.target || r.archive_target || '—')}</dd>
      <dt>Indication</dt><dd>${esc(r.indication || r.archive_indication || '—')}</dd>
      <dt>Sponsor</dt><dd>${esc(r.sponsor || '—')}</dd>
      <dt>Phase</dt><dd>${esc(r.phase || '—')}</dd>
    </dl>

    <div class="section-title">Predictions</div>
    ${stats}

    ${r.why ? `<div class="section-title" style="margin-top:var(--space-6)">Stated reason</div>
      <div class="chart-sub">${esc(r.why)}</div>` : ''}

    <div class="section-title" style="margin-top:var(--space-6)">Outcome record</div>
    <div>${r.link ? `<a class="lb-nct" href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">
        ${esc(r.reference || 'source')} · ${esc(r.source || '')} ↗</a>` : '—'}</div>
  </div></div>`;
  slot.querySelector('.drawer-backdrop').addEventListener('click', (e) => {
    if (e.target.classList.contains('drawer-backdrop')) slot.innerHTML = '';
  });
  $('#drawer-close').addEventListener('click', () => { slot.innerHTML = ''; });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#drawer-slot').innerHTML = '';
});

async function pollRefresh() {
  if (STATE.polling) return;
  STATE.polling = setInterval(async () => {
    try {
      const d = await (await fetch('/api/readouts/refresh/status')).json();
      const lines = (d.log || []).slice(-3).map(esc).join('<br>');
      if (d.running) {
        $('#refresh-note').innerHTML =
          `<div class="banner banner--info"><span class="spinner"></span>
             Checking for new readouts…<br><span class="chart-sub">${lines}</span></div>`;
        return;
      }
      clearInterval(STATE.polling);
      STATE.polling = null;
      $('#refresh-btn').disabled = false;
      $('#refresh-btn').textContent = 'Check for new readouts';
      if (d.error) {
        $('#refresh-note').innerHTML = `<div class="banner banner--error">${esc(d.error)}</div>`;
      } else {
        const res = d.result || {};
        $('#refresh-note').innerHTML =
          `<div class="banner banner--info">Checked ${fmtInt(res.found)} candidates ·
             <b>${fmtInt(res.added)}</b> new readout${res.added === 1 ? '' : 's'} ·
             ${fmtInt(res.kept)} had a verifiable structure.</div>`;
        load();
      }
    } catch (e) { /* keep polling */ }
  }, 2000);
}

$('#refresh-btn').addEventListener('click', async () => {
  const b = $('#refresh-btn');
  b.disabled = true;
  b.innerHTML = '<span class="spinner"></span>&nbsp;Checking…';
  try {
    const r = await fetch('/api/readouts/refresh', { method: 'POST' });
    if (!r.ok) throw new Error((await r.json()).detail || 'could not start');
    pollRefresh();
  } catch (e) {
    b.disabled = false;
    b.textContent = 'Check for new readouts';
    $('#refresh-note').innerHTML = `<div class="banner banner--error">${esc(e.message)}</div>`;
  }
});

for (const [sel, key, attr] of [['#outcome-seg', 'outcome', 'outcome'],
                                ['#timing-seg', 'timing', 'timing']]) {
  document.querySelectorAll(sel + ' button').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll(sel + ' button').forEach((o) =>
        o.setAttribute('aria-pressed', String(o === b)));
      STATE[key] = b.dataset[attr];
      load();
    });
  });
}

(window.authReady || Promise.resolve()).then(load);
