/* /analysis — outcome mix across Clinical Risk Score bands.
 *
 * Two views of one dataset: absolute counts, and the same bars normalised per
 * band. The count chart shows where the trials are; the share chart shows
 * whether the risk score tracks the outcome, which the counts alone hide
 * because the low-Clinical Risk Score band holds far more programmes than the rest.
 */

const $ = (s) => document.querySelector(s);
const fmtInt = (n) => (n === null || n === undefined ? '--' : n.toLocaleString('en-US'));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATE = {
  window: 'prospective', web: 'frozen',
  dataset: 'programmes', scope: 'all',
  // Default to the strictest view: frozen (model-only) predictions, and only
  // programmes with an asserted FDA outcome.
  ongoing: 0, undefined_: 0,
  data: null, recOffset: 0, recSort: 'timestamp', recOrder: 'desc',
};

// Stack order is fixed bottom-up so a band's failure share is always measured
// from the same baseline and can be compared across bands by eye.
const SERIES = [
  { key: 'failure', label: 'Failure', color: 'var(--outcome-failure)', flag: null },
  { key: 'success', label: 'Success', color: 'var(--outcome-success)', flag: null },
  { key: 'ongoing', label: 'Ongoing', color: 'var(--outcome-ongoing)', flag: 'ongoing' },
  { key: 'undefined', label: 'Outcome unknown', color: 'var(--outcome-undefined)', flag: 'undefined_' },
];

function make(tag, attrs, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

function tooltipFor(host) {
  let t = host.querySelector('.tooltip');
  if (!t) { t = document.createElement('div'); t.className = 'tooltip'; host.appendChild(t); }
  return t;
}

function showTip(tip, host, x, y, html) {
  tip.innerHTML = html;
  tip.classList.add('on');
  const left = Math.max(0, Math.min(x - tip.offsetWidth / 2, host.clientWidth - tip.offsetWidth));
  tip.style.left = left + 'px';
  tip.style.top = Math.max(0, y - tip.offsetHeight - 10) + 'px';
}

function niceTicks(max, count) {
  if (!(max > 0)) return { ticks: [0], top: 1 };
  const raw = max / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
  return { ticks, top };
}

async function load() {
  try {
    const r = await fetch(`/api/analysis?window=${STATE.window}&web=${STATE.web}` +
                          `&ongoing=${STATE.ongoing}&undefined=${STATE.undefined_}` +
                          `&dataset=${STATE.dataset}&scope=${STATE.scope}`);
    if (!r.ok) throw new Error((await r.json()).detail || `request failed (${r.status})`);
    STATE.data = await r.json();
    $('#error-slot').innerHTML = '';
    render();
  } catch (e) {
    $('#error-slot').innerHTML = `<div class="banner banner--error">${esc(e.message)}</div>`;
  }
}

function render() {
  const d = STATE.data;
  const t = d.totals;
  const decided = t.failure + t.success;

  const windowText = STATE.window === 'prospective'
    ? 'averaged over predictions made before the readout'
    : 'averaged over every prediction';
  const webText = { both: 'frozen and unfrozen runs',
                    frozen: 'frozen runs only (web search off)',
                    unfrozen: 'unfrozen runs only (web search on)' }[STATE.web];
  const unit = STATE.dataset === 'readouts' ? 'readout molecules' : 'programmes';
  $('#summary').textContent = `${fmtInt(d.programmes)} ${unit} · ${windowText} · ${webText}`;
  warnOneSided(d);

  $('#stat-row').innerHTML = [
    { label: STATE.dataset === 'readouts' ? 'Molecules' : 'Programmes',
      value: fmtInt(d.programmes),
      sub: STATE.dataset === 'readouts' ? 'one row per molecule and outcome' : 'one row per molecule' },
    { label: 'Failures', value: fmtInt(t.failure),
      sub: decided ? `${Math.round(100 * t.failure / decided)}% of decided` : '—' },
    { label: 'Successes', value: fmtInt(t.success),
      sub: decided ? `${Math.round(100 * t.success / decided)}% of decided` : '—' },
    { label: 'Ongoing', value: fmtInt(t.ongoing),
      sub: STATE.ongoing ? 'no outcome yet' : 'excluded' },
    { label: 'Unknown', value: fmtInt(t.undefined),
      sub: STATE.undefined_ ? 'trials ran, result not established' : 'excluded' },
    { label: 'Never tested', value: fmtInt(d.excluded_never_tested),
      sub: 'excluded — no application, no trial' },
  ].map((x) => `<div class="stat-tile"><div class="label">${esc(x.label)}</div>
     <div class="value">${x.value}</div><div class="sub">${esc(x.sub)}</div></div>`).join('');

  const active = SERIES.filter((s) => !s.flag || STATE[s.flag]);
  $('#count-sub').textContent =
    `${fmtInt(d.programmes)} programmes across 10 bands of the 1-100 Clinical Risk Score range · ` +
    `${STATE.window === 'prospective' ? 'pre-readout' : 'all'} predictions, ` +
    `${STATE.web === 'both' ? 'frozen + unfrozen' : STATE.web}`;
  drawStacked($('#chart-count'), active, false);
  drawStacked($('#chart-pct'), active, true);

  drawCurves();
  loadRecords();

  const legend = active.map((s) =>
    `<span class="legend-item"><span class="legend-swatch" style="background:${s.color}"></span>${s.label}</span>`).join('');
  $('#legend-1').innerHTML = legend;
  $('#legend-2').innerHTML = legend;
}

const OUTCOME_PILL = {
  success: ['pill--ok', 'FDA approved'],
  failure: ['pill--bad', 'Failed'],
  ongoing: ['pill--muted', 'Ongoing'],
  undefined: ['pill--warn', 'Unknown'],
};

function recQuery(extra) {
  const p = new URLSearchParams({
    window: STATE.window, web: STATE.web,
    dataset: STATE.dataset, scope: STATE.scope,
    ongoing: STATE.ongoing, undefined: STATE.undefined_,
    sort: STATE.recSort, order: STATE.recOrder,
    limit: 100, offset: STATE.recOffset, ...extra,
  });
  return p.toString();
}

async function loadRecords() {
  try {
    const r = await fetch('/api/analysis/records?' + recQuery());
    if (!r.ok) throw new Error('records failed (' + r.status + ')');
    const d = await r.json();
    STATE.records = d;
    renderRecords(d);
  } catch (e) {
    $('#records-body').innerHTML =
      `<tr><td colspan="11" class="chart-sub" style="padding:var(--space-4)">${esc(e.message)}</td></tr>`;
  }
}

function renderRecords(d) {
  $('#records-count').textContent =
    `${fmtInt(d.total)} predictions averaged into the ${fmtInt(STATE.data.programmes)} programmes above`;
  $('#records-body').innerHTML = d.rows.map((r) => {
    const [cls, label] = OUTCOME_PILL[r.outcome] || ['pill--muted', r.outcome];
    const pct = (v) => (v === null || v === undefined ? '--' : (v * 100).toFixed(1) + '%');
    return `<tr data-id="${r.id}" data-pk="${esc(r.pk)}">
      <td class="mono">${esc((r.timestamp || '').replace('T', ' ').slice(0, 19))}</td>
      <td>${esc(r.drug || '--')}</td>
      <td class="mono"><span class="truncate" title="${esc(r.smiles)}">${esc(r.smiles || '--')}</span></td>
      <td><span class="truncate" title="${esc(r.target)}">${esc(r.target || '--')}</span></td>
      <td><span class="truncate truncate--wide" title="${esc(r.indication)}">${esc(r.indication || '--')}</span></td>
      <td class="num">${r.cdr_score === null ? '--' : r.cdr_score}</td>
      <td class="num">${pct(r.tcsp)}</td>
      <td class="num">${pct(r.p1)} / ${pct(r.p2)} / ${pct(r.p3)}</td>
      <td><span class="pill ${r.has_web ? 'pill--live' : 'pill--muted'}">${r.has_web ? 'On' : 'Off'}</span></td>
      <td><span class="pill ${cls}">${esc(label)}</span></td>
      <td class="mono">${esc(r.outcome_date || '--')}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="11" class="chart-sub" style="padding:var(--space-4)">No records for this selection.</td></tr>`;

  document.querySelectorAll('#records-body tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => openRecord(tr.dataset.id, tr.dataset.pk));
  });
  document.querySelectorAll('#records-table th.sortable').forEach((th) => {
    const a = th.querySelector('.th-arrow');
    if (a) a.textContent = STATE.recSort === th.dataset.sort ? (STATE.recOrder === 'asc' ? ' \u25b2' : ' \u25bc') : '';
  });

  const from = d.total ? d.offset + 1 : 0;
  const to = Math.min(d.offset + d.limit, d.total);
  $('#records-page').textContent = `Showing ${fmtInt(from)}-${fmtInt(to)} of ${fmtInt(d.total)}`;
  $('#rec-prev').disabled = d.offset === 0;
  $('#rec-next').disabled = to >= d.total;
}

async function openRecord(id, pk) {
  const slot = $('#drawer-slot');
  const row = (STATE.records.rows || []).find((x) => String(x.id) === String(id)) || {};
  slot.innerHTML = `<div class="drawer-backdrop"><div class="drawer">
      <div class="loading-note"><span class="spinner"></span> Loading record…</div></div></div>`;
  slot.querySelector('.drawer-backdrop').addEventListener('click', (e) => {
    if (e.target.classList.contains('drawer-backdrop')) slot.innerHTML = '';
  });

  let d = {};
  try { d = await (await fetch('/api/row/' + encodeURIComponent(id))).json(); } catch (e) { /* show what we have */ }

  const [cls, label] = OUTCOME_PILL[row.outcome] || ['pill--muted', row.outcome || 'unknown'];
  const url = row.announcement_url;
  const isFda = url && url.includes('accessdata.fda.gov');
  slot.querySelector('.drawer').innerHTML = `
    <div class="drawer-head">
      <div>
        <h2>${esc(row.drug || 'Record')}</h2>
        <div class="chart-sub">${esc((row.timestamp || '').replace('T', ' ').slice(0, 19))} · record #${esc(id)}</div>
      </div>
      <button class="close-btn" id="drawer-close" aria-label="Close">×</button>
    </div>

    <div class="section-title">Real-world outcome</div>
    <div style="margin-bottom:var(--space-3)"><span class="pill ${cls}">${esc(label)}</span></div>
    <dl class="kv" style="margin-bottom:var(--space-4)">
      <dt>Announced</dt><dd>${esc(row.outcome_date || 'no date — not a dated outcome')}</dd>
      <dt>Source</dt><dd>${isFda ? 'openFDA Drugs@FDA' : (url ? 'ClinicalTrials.gov' : '--')}</dd>
    </dl>
    ${url ? `<a class="btn" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">
        ${isFda ? 'Open the FDA approval letter' : 'Open the trial record'} ↗</a>`
          : `<div class="chart-sub">No announcement link: this outcome has no official document on file.</div>`}

    <div class="section-title" style="margin-top:var(--space-6)">Prediction</div>
    <dl class="kv">
      <dt>Clinical Risk Score (calibrated)</dt><dd>${esc(row.cdr_score)}</dd>
      <dt>TCSP</dt><dd>${row.tcsp === null || row.tcsp === undefined ? '--' : (row.tcsp * 100).toFixed(1) + '%'} <span class="chart-sub">non-calibrated</span></dd>
      <dt>Web search</dt><dd>${row.has_web ? 'On — not frozen' : 'Off — frozen, knowledge to January 2025'}</dd>
      <dt>Model</dt><dd>${esc(modelOf(d.model_version))}${modelOf(d.model_version) === 'V1'
        ? ' <span class="chart-sub">— formerly MedChem Score V25</span>' : ''}</dd>
      <dt>SMILES</dt><dd class="mono">${esc(row.smiles || '--')}</dd>
      <dt>Target</dt><dd>${esc(row.target || '--')}</dd>
      <dt>Indication</dt><dd>${esc(row.indication || '--')}</dd>
      <dt>Fingerprint</dt><dd class="mono">${esc(row.tsa_fingerprint || '--')}</dd>
      <dt>Timestamp verified</dt><dd>${esc((d.verification || {}).status || 'not checked')}</dd>
    </dl>

    ${d.tsa_manifest ? `<div class="section-title" style="margin-top:var(--space-6)">Signed manifest</div>
      <pre class="manifest">${esc(d.tsa_manifest)}</pre>` : ''}`;
  $('#drawer-close').addEventListener('click', () => { slot.innerHTML = ''; });
}

/* The app only began stamping its model on 2026-10-12, with V2. An earlier row
   carries no stamp because there was one model then -- shipped as MedChem Score
   V25, now called V1 -- so an absent value reads as V1, not as unknown. */
function modelOf(v) {
  const m = (v === null || v === undefined) ? '' : String(v).trim();
  return m || 'V1';
}

function safeUrl(u) {
  try {
    const p = new URL(String(u), window.location.origin);
    return (p.protocol === 'http:' || p.protocol === 'https:') ? p.href : '';
  } catch (e) { return ''; }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#drawer-slot').innerHTML = '';
});

$('#rec-prev').addEventListener('click', () => {
  STATE.recOffset = Math.max(0, STATE.recOffset - 100); loadRecords();
});
$('#rec-next').addEventListener('click', () => { STATE.recOffset += 100; loadRecords(); });
document.querySelectorAll('#records-table th.sortable').forEach((th) => {
  th.addEventListener('click', () => {
    const k = th.dataset.sort;
    if (STATE.recSort === k) STATE.recOrder = STATE.recOrder === 'asc' ? 'desc' : 'asc';
    else { STATE.recSort = k; STATE.recOrder = k === 'timestamp' ? 'desc' : 'asc'; }
    STATE.recOffset = 0;
    loadRecords();
  });
});

function drawCurves() {
  const c = STATE.data.curves;
  for (const id of ['#chart-roc', '#chart-pr']) {
    $(id).querySelectorAll('svg').forEach((n) => n.remove());
  }
  if (!c) {
    const msg = 'Needs both outcomes present; this selection has only one.';
    $('#roc-sub').textContent = msg;
    $('#pr-sub').textContent = msg;
    return;
  }
  $('#roc-sub').innerHTML =
    `AUC <b>${c.roc_auc.toFixed(3)}</b> · ${fmtInt(c.n_pos)} successes vs ${fmtInt(c.n_neg)} failures` +
    ` · 0.5 would be a coin flip`;
  $('#pr-sub').innerHTML =
    `AUC <b>${c.pr_auc.toFixed(3)}</b> · baseline <b>${c.baseline.toFixed(3)}</b>` +
    ` — the score to beat, since that share of programmes succeed anyway`;

  drawCurve($('#chart-roc'), c.roc, {
    xLabel: 'False positive rate (failures called success)',
    yLabel: 'True positive rate (successes found)',
    reference: 'diagonal', tip: (p) => `FPR ${p.x.toFixed(3)} · TPR ${p.y.toFixed(3)}`,
  });
  drawCurve($('#chart-pr'), c.pr, {
    xLabel: 'Recall', yLabel: 'Precision',
    reference: c.baseline, tip: (p) => `recall ${p.x.toFixed(3)} · precision ${p.y.toFixed(3)}`,
  });
}

function drawCurve(host, points, opt) {
  const tip = tooltipFor(host);
  const W = 460, H = 360;
  const pad = { t: 14, r: 16, b: 46, l: 52 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const svg = make('svg', { viewBox: `0 0 ${W} ${H}` });
  svg.style.width = '100%';
  svg.style.height = 'auto';

  const X = (v) => pad.l + v * plotW;
  const Y = (v) => pad.t + plotH - v * plotH;

  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    svg.appendChild(make('line', { x1: pad.l, x2: pad.l + plotW, y1: Y(v), y2: Y(v),
                                   stroke: 'var(--grid)', 'stroke-width': 1 }));
    svg.appendChild(make('text', { x: pad.l - 8, y: Y(v) + 4, 'text-anchor': 'end',
                                   'font-size': 10, fill: 'var(--axis-ink)' }, v.toFixed(2)));
    svg.appendChild(make('text', { x: X(v), y: pad.t + plotH + 16, 'text-anchor': 'middle',
                                   'font-size': 10, fill: 'var(--axis-ink)' }, v.toFixed(2)));
  }

  // What "no skill" looks like, drawn so the curve is read against it.
  if (opt.reference === 'diagonal') {
    svg.appendChild(make('line', { x1: X(0), y1: Y(0), x2: X(1), y2: Y(1),
                                   stroke: 'var(--text-muted)', 'stroke-width': 1.5,
                                   'stroke-dasharray': '4 4', opacity: 0.8 }));
  } else if (typeof opt.reference === 'number') {
    svg.appendChild(make('line', { x1: X(0), y1: Y(opt.reference), x2: X(1), y2: Y(opt.reference),
                                   stroke: 'var(--text-muted)', 'stroke-width': 1.5,
                                   'stroke-dasharray': '4 4', opacity: 0.8 }));
  }

  const d = points.map((p, i) => (i ? 'L' : 'M') + X(p.x).toFixed(2) + ' ' + Y(p.y).toFixed(2)).join(' ');
  svg.appendChild(make('path', { d, fill: 'none', stroke: 'var(--accent-blue)',
                                 'stroke-width': 2, 'stroke-linejoin': 'round',
                                 'stroke-linecap': 'round' }));
  // With few programmes the curve is a short staircase, so show the steps.
  if (points.length <= 60) {
    for (const p of points) {
      svg.appendChild(make('circle', { cx: X(p.x), cy: Y(p.y), r: 2.6,
                                       fill: 'var(--accent-blue)',
                                       stroke: 'var(--chart-surface)', 'stroke-width': 1 }));
    }
  }

  svg.appendChild(make('text', { x: pad.l + plotW / 2, y: H - 8, 'text-anchor': 'middle',
                                 'font-size': 11, fill: 'var(--axis-ink)' }, opt.xLabel));
  svg.appendChild(make('text', { x: 12, y: pad.t + plotH / 2, 'text-anchor': 'middle',
                                 'font-size': 11, fill: 'var(--axis-ink)',
                                 transform: `rotate(-90 12 ${pad.t + plotH / 2})` }, opt.yLabel));

  const hit = make('rect', { x: pad.l, y: pad.t, width: plotW, height: plotH, fill: 'transparent' });
  hit.style.cursor = 'crosshair';
  const marker = make('circle', { r: 4.5, fill: 'var(--accent-blue)',
                                  stroke: 'var(--chart-surface)', 'stroke-width': 2, opacity: 0 });
  hit.addEventListener('mousemove', (ev) => {
    const box = svg.getBoundingClientRect();
    const scale = W / box.width;
    const mx = (ev.clientX - box.left) * scale;
    let best = points[0], bd = Infinity;
    for (const p of points) {
      const dd = Math.abs(X(p.x) - mx);
      if (dd < bd) { bd = dd; best = p; }
    }
    marker.setAttribute('cx', X(best.x));
    marker.setAttribute('cy', Y(best.y));
    marker.setAttribute('opacity', 1);
    showTip(tip, host, X(best.x) / scale, Y(best.y) / scale, opt.tip(best));
  });
  hit.addEventListener('mouseleave', () => {
    tip.classList.remove('on');
    marker.setAttribute('opacity', 0);
  });
  svg.appendChild(hit);
  svg.appendChild(marker);
  host.insertBefore(svg, tip);
}

function drawStacked(host, series, asPct) {
  host.querySelectorAll('svg').forEach((n) => n.remove());
  const tip = tooltipFor(host);
  const bins = STATE.data.bins;

  const W = 960, H = 320;
  const pad = { t: 18, r: 14, b: 54, l: 64 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const svg = make('svg', { viewBox: `0 0 ${W} ${H}` });
  svg.style.width = '100%';
  svg.style.height = 'auto';

  const value = (b, k) => (asPct ? (b.total ? (b[k] / b.total) * 100 : 0) : b[k]);
  const stackTotal = (b) => series.reduce((a, s) => a + value(b, s.key), 0);
  const maxV = asPct ? 100 : Math.max(1, ...bins.map(stackTotal));
  const { ticks, top } = asPct
    ? { ticks: [0, 25, 50, 75, 100], top: 100 }
    : niceTicks(maxV, 4);

  for (const v of ticks) {
    const y = pad.t + plotH - (v / top) * plotH;
    svg.appendChild(make('line', { x1: pad.l, x2: pad.l + plotW, y1: y, y2: y,
                                   stroke: 'var(--grid)', 'stroke-width': 1 }));
    svg.appendChild(make('text', { x: pad.l - 8, y: y + 4, 'text-anchor': 'end',
                                   'font-size': 11, fill: 'var(--axis-ink)' },
      asPct ? v + '%' : fmtInt(v)));
  }

  const slot = plotW / bins.length;
  const barW = Math.min(54, slot - 10);

  bins.forEach((b, i) => {
    const x = pad.l + i * slot + (slot - barW) / 2;
    let acc = 0;
    series.forEach((s) => {
      const v = value(b, s.key);
      if (v <= 0) { return; }
      const h = (v / top) * plotH;
      const y = pad.t + plotH - ((acc + v) / top) * plotH;
      acc += v;
      // 2px surface gap between stacked segments so the boundary reads
      const rect = make('rect', { x, y, width: barW, height: Math.max(h - 2, 1),
                                  rx: 2, ry: 2, fill: s.color });
      rect.style.cursor = 'crosshair';
      const pct = b.total ? (100 * b[s.key] / b.total).toFixed(1) : '0.0';
      rect.addEventListener('mouseenter', () => showTip(tip, host, x + barW / 2, y,
        `<b>Clinical Risk Score ${b.label}</b> · ${s.label}<br>` +
        `<b>${fmtInt(b[s.key])}</b> of ${fmtInt(b.total)} programmes (${pct}%)`));
      rect.addEventListener('mouseleave', () => tip.classList.remove('on'));
      svg.appendChild(rect);
    });

    if (!asPct && b.total) {
      svg.appendChild(make('text', {
        x: x + barW / 2, y: pad.t + plotH - (stackTotal(b) / top) * plotH - 6,
        'text-anchor': 'middle', 'font-size': 10, fill: 'var(--text-secondary)',
      }, fmtInt(Math.round(stackTotal(b)))));
    }

    svg.appendChild(make('text', { x: x + barW / 2, y: pad.t + plotH + 18,
                                   'text-anchor': 'middle', 'font-size': 10,
                                   fill: 'var(--axis-ink)' }, b.label));
  });

  svg.appendChild(make('line', { x1: pad.l, x2: pad.l + plotW, y1: pad.t + plotH,
                                 y2: pad.t + plotH, stroke: 'var(--grid)', 'stroke-width': 1 }));
  svg.appendChild(make('text', { x: pad.l + plotW / 2, y: H - 10, 'text-anchor': 'middle',
                                 'font-size': 11, fill: 'var(--axis-ink)' },
    'Clinical Risk Score band (lower is better)'));
  svg.appendChild(make('text', { x: 13, y: pad.t + plotH / 2, 'text-anchor': 'middle',
                                 'font-size': 11, fill: 'var(--axis-ink)',
                                 transform: `rotate(-90 13 ${pad.t + plotH / 2})` },
    asPct ? 'share of band' : 'trials'));

  host.insertBefore(svg, tip);
}

/* The dataset button carries "source|scope" in one attribute, because the two
   always move together: there is no readouts-without-a-scope state, and no scope
   that means anything for the curated programmes. */
document.querySelectorAll('#dataset-seg button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#dataset-seg button').forEach((o) =>
      o.setAttribute('aria-pressed', String(o === b)));
    const [ds, sc] = b.dataset.dataset.split('|');
    STATE.dataset = ds;
    STATE.scope = sc;
    syncDatasetUi();
    STATE.recOffset = 0;
    load();
  });
});

/* A selection can be legitimate and still have nothing to say -- on this archive,
   Readouts + Prospective leaves four molecules, all failures, because every
   genuinely blind readout we hold failed. Saying so beats an empty chart. */
function warnOneSided(d) {
  const note = document.querySelector('#dataset-note');
  if (!note || STATE.dataset !== 'readouts') return;
  const t = d.totals || {};
  if (t.success && t.failure) return;
  const missing = t.success ? 'failures' : 'successes';
  note.insertAdjacentHTML('beforeend',
    `<div class="banner banner--error">This selection has no ${esc(missing)}:
     ${fmtInt(t.success || 0)} approved, ${fmtInt(t.failure || 0)} failed. The bars are
     real, but ROC and PR need both classes, so the curves are blank. Prospective
     narrows to predictions made before the data was public, and every readout that
     qualifies on this archive failed — switch to Retrospective to score the set.</div>`);
}

/* Readouts carry only success or failure -- there is no ongoing or unknown row to
   include, so those toggles are hidden rather than left sitting there doing
   nothing. */
function syncDatasetUi() {
  const readouts = STATE.dataset === 'readouts';
  const box = document.querySelector('#outcome-toggles');
  if (box) box.style.display = readouts ? 'none' : 'contents';
  const note = document.querySelector('#dataset-note');
  if (!note) return;
  if (!readouts) { note.innerHTML = ''; return; }
  const WHAT = {
    all: 'Every readout with a verifiable structure that the archive has predicted. ' +
         'Includes results that were already public when predicted.',
    blind: 'Only readouts where at least one prediction predates the data becoming public.',
    blind_frozen: 'Only readouts whose data became public after January 2025. A web-off run ' +
                  'consults nothing outside the model, so it could not have known these ' +
                  'whatever the prediction timestamp.',
  };
  note.innerHTML = `<div class="banner">${esc(WHAT[STATE.scope] || '')}
    One point per molecule and outcome, averaged over the archive records the window
    and run-type selection actually cover.</div>`;
}

for (const [sel, key, attr] of [['#window-seg', 'window', 'window'],
                                ['#web-seg', 'web', 'web'],
                                ['#ongoing-seg', 'ongoing', 'ongoing'],
                                ['#undefined-seg', 'undefined_', 'undefined']]) {
  document.querySelectorAll(sel + ' button').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll(sel + ' button').forEach((o) =>
        o.setAttribute('aria-pressed', String(o === b)));
      STATE[key] = (key === 'window' || key === 'web')
        ? b.dataset[attr] : Number(b.dataset[attr]);
      STATE.recOffset = 0;
      load();
    });
  });
}

syncDatasetUi();
(window.authReady || Promise.resolve()).then(load);
