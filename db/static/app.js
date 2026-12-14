/* AlphaForge Evidence Explorer -- front end.
 *
 * Charts are hand-drawn SVG: no chart library, so nothing is fetched from a CDN
 * and the marks obey the design system directly. Both charts encode the score on
 * a positional axis and use colour only as a redundant second channel for the
 * risk band, which is why the reserved status palette is safe here -- every band
 * also carries a written label in the legend, the tooltip and the table.
 */

const $ = (sel) => document.querySelector(sel);

const STATE = {
  query: { smiles: '', target: '', indication: '', match: 'contains', web: 'any',
           smilesMode: 'molecule' },
  metric: 'cdr_score',
  sort: 'timestamp',
  order: 'desc',
  limit: 100,
  offset: 0,
  total: 0,
  stats: null,
  rows: [],
  busy: false,
  seq: 0,          // request token: a late reply from a superseded query is dropped
};

/* Only the Clinical Risk Score is calibrated. TCSP and the phase probabilities are raw
   model output, so every place they are shown says "non-calibrated" -- in the
   label itself, not in a footnote someone can miss. */
const METRICS = {
  cdr_score: { label: 'Clinical Risk Score', short: 'Clinical Risk Score', unit: '', better: 'lower',
               calibrated: true,
               blurb: 'Clinical Development Risk, 0-100. Lower is better. Calibrated.' },
  tcsp:      { label: 'Non-calibrated clinical success probability', short: 'TCSP',
               unit: '%', better: 'higher', calibrated: false,
               blurb: 'Raw model probability of clearing all three phases. Not calibrated.' },
  p1:        { label: 'Non-calibrated Phase 1 transition probability', short: 'P1',
               unit: '%', better: 'higher', calibrated: false, blurb: 'Raw model output. Not calibrated.' },
  p2:        { label: 'Non-calibrated Phase 2 transition probability', short: 'P2',
               unit: '%', better: 'higher', calibrated: false, blurb: 'Raw model output. Not calibrated.' },
  p3:        { label: 'Non-calibrated Phase 3 transition probability', short: 'P3',
               unit: '%', better: 'higher', calibrated: false, blurb: 'Raw model output. Not calibrated.' },
};

/* The model behind a web-off run has a fixed training cutoff, so those records
   reflect what was knowable then -- not today. */
const KNOWLEDGE_CUTOFF = 'January 2025';

/* Reserved status palette, mapped onto the app's own Clinical Risk Score bands. Never the only
   channel: each band is named wherever it is drawn. */
const BANDS = [
  { key: 'good',     label: 'Good',      color: 'var(--risk-good)' },
  { key: 'warning',  label: 'Moderate',  color: 'var(--risk-warning)' },
  { key: 'serious',  label: 'Concerning',color: 'var(--risk-serious)' },
  { key: 'critical', label: 'Critical',  color: 'var(--risk-critical)' },
];

function bandFor(metric, v) {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  // Clinical Risk Score is a risk score (lower is better); the probabilities run the other way.
  const risk = METRICS[metric].better === 'lower' ? v : 100 - v;
  if (risk <= 30) return BANDS[0];
  if (risk <= 50) return BANDS[1];
  if (risk <= 70) return BANDS[2];
  return BANDS[3];
}

const fmtInt = (n) => (n === null || n === undefined ? '--' : n.toLocaleString('en-US'));
const fmt1 = (n) => (n === null || n === undefined || Number.isNaN(n) ? '--' : n.toFixed(1));
const fmtPct = (n) => (n === null || n === undefined ? '--' : (n * 100).toFixed(1) + '%');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Reference URLs come from web-search results captured in the archive, i.e.
   third-party content this app did not author. Escaping keeps them inside the
   attribute, but an href is still executed as a URL, so anything that isn't
   plain http(s) -- javascript:, data:, vbscript: -- is dropped rather than
   linked. The title still renders as text. */
/* openssl prints GeneralizedTime as "Sep 11 04:34:52 2026 GMT" -- day-of-month
   space-padded to two columns. Show the expectation in exactly that shape, so a
   reader can compare it against their terminal character for character rather
   than translating from ISO. */
function opensslTime(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return null;
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
             'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const p2 = (n) => String(n).padStart(2, '0');
  return `${M} ${String(d.getUTCDate()).padStart(2, ' ')} ` +
         `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} ` +
         `${d.getUTCFullYear()} GMT`;
}

function safeUrl(u) {
  const raw = String(u ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw, window.location.origin);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.href : '';
  } catch (e) {
    return '';
  }
}

function qs(extra = {}) {
  const p = new URLSearchParams();
  const q = STATE.query;
  if (q.smiles) p.set('smiles', q.smiles);
  if (q.target) p.set('target', q.target);
  if (q.indication) p.set('indication', q.indication);
  p.set('match', q.match);
  p.set('smiles_mode', q.smilesMode);
  if (q.web && q.web !== 'any') p.set('web', q.web);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p.toString();
}

/* A link from /readouts lands here with the molecule, target and indication
   already chosen, so the explorer opens on that search rather than making
   someone retype a SMILES. */
function applyUrlQuery() {
  const p = new URLSearchParams(window.location.search);
  let any = false;
  for (const [param, el] of [['smiles', '#f-smiles'], ['target', '#f-target'],
                             ['indication', '#f-indication']]) {
    const v = p.get(param);
    if (v) { $(el).value = v; STATE.query[param] = v; any = true; }
  }
  const mode = p.get('smiles_mode');
  if (mode && ['molecule', 'skeleton', 'text'].includes(mode)) {
    STATE.query.smilesMode = mode;
    document.querySelectorAll('#smiles-seg button').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.smilesmode === mode)));
  }
  const match = p.get('match');
  if (match && ['contains', 'exact'].includes(match)) {
    STATE.query.match = match;
    document.querySelectorAll('#match-seg button').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.match === match)));
  }
  /* Web search filter. `on`/`off` are accepted as the UI spells them, plus the
     plain-language spellings a hand-written link is likely to use, so a URL that
     says web=frozen lands on Off rather than being silently ignored. */
  const WEB = { any: 'any', on: 'on', off: 'off',
                true: 'on', false: 'off', '1': 'on', '0': 'off',
                unfrozen: 'on', frozen: 'off' };
  const web = WEB[(p.get('web') || '').trim().toLowerCase()];
  if (web) {
    STATE.query.web = web;
    any = true;
    document.querySelectorAll('#web-seg button').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.web === web)));
  }
  return any;
}

/* ------------------------------------------------------------------ loading */
async function boot() {
  try {
    const meta = await (await fetch('/api/meta')).json();
    $('#corpus-meta').innerHTML =
      `<b>${fmtInt(meta.total)}</b> timestamped predictions<br>${esc(meta.first.slice(0, 10))} – ${esc(meta.last.slice(0, 10))}`;
    $('#targets').innerHTML = meta.targets.map((t) => `<option value="${esc(t)}">`).join('');
    $('#indications').innerHTML = meta.indications.map((t) => `<option value="${esc(t)}">`).join('');
  } catch (e) {
    $('#corpus-meta').textContent = 'corpus unavailable';
  }
  // A search the URL asked for is a real search, not the empty opening one, so
  // it is not flagged auto and does count as usage.
  const fromUrl = applyUrlQuery();
  runSearch(false, !fromUrl);
}

async function runSearch(keepOffset = false, auto = false) {
  // A click that lands while a query is in flight used to be dropped, so
  // flipping a mode during a slow text scan left the previous answer on screen
  // looking like the new one. Instead every call supersedes the last: responses
  // carry a token and a stale one is ignored.
  const token = ++STATE.seq;
  STATE.busy = true;
  if (!keepOffset) STATE.offset = 0;
  $('#search-btn').disabled = true;
  $('#search-btn').innerHTML = '<span class="spinner"></span>&nbsp;Verifying…';
  $('#error-slot').innerHTML = '';

  try {
    const [res, stats] = await Promise.all([
      fetch('/api/search?' + qs({
        sort: STATE.sort, order: STATE.order, limit: STATE.limit, offset: STATE.offset,
        // The first query runs by itself so the page is not empty on arrival.
        // Flagged so usage counts searches people actually asked for, rather
        // than turning every page view into a search.
        ...(auto ? { auto: '1' } : {}),
      })).then((r) => { if (!r.ok) throw new Error('search failed (' + r.status + ')'); return r.json(); }),
      fetch('/api/stats?' + qs({ metric: STATE.metric }))
        .then((r) => { if (!r.ok) throw new Error('stats failed (' + r.status + ')'); return r.json(); }),
    ]);
    if (token !== STATE.seq) return;            // superseded; discard
    STATE.total = res.total;
    STATE.rows = res.rows;
    STATE.stats = stats;
    renderSmilesNote(res.smiles_resolved);
    render();
  } catch (e) {
    if (token !== STATE.seq) return;
    $('#error-slot').innerHTML = `<div class="banner banner--error">${esc(e.message)}</div>`;
  } finally {
    if (token === STATE.seq) {
      STATE.busy = false;
      $('#search-btn').disabled = false;
      $('#search-btn').textContent = 'Search';
    }
  }
}

/* Say out loud how a structure query was read: which molecule it resolved to,
   and how many different spellings of it the archive turned out to hold. That
   number is the whole argument for structure search over string search. */
function renderSmilesNote(r) {
  const el = $('#smiles-note');
  if (!r) { el.innerHTML = ''; return; }
  if (!r.ok) {
    el.innerHTML = `<div class="smiles-note smiles-note--bad">` +
      `RDKit could not read that structure (${esc(r.error || 'invalid')}) — ` +
      `no records can match. Switch to <b>Text</b> to search the raw string instead.</div>`;
    return;
  }
  const n = r.spellings;
  const which = r.mode === 'skeleton' ? 'skeleton' : 'molecule';
  el.innerHTML = `<div class="smiles-note smiles-note--ok">` +
    `<span>Matched as a ${which}: <code>${esc(r.canonical || '')}</code></span>` +
    `<span><code>${esc(r.mode === 'skeleton' ? r.skeleton : r.inchikey)}</code></span>` +
    (n ? `<span>${n === 1 ? 'one spelling' : `<b>${n} different spellings</b>`} in the archive</span>` : '') +
    `</div>`;
}

/* ------------------------------------------------------------------- render */
function render() {
  const has = STATE.total > 0;
  $('#results').hidden = !has;
  $('#empty-slot').innerHTML = has ? ''
    : '<div class="empty">No records match this query.<br>Try “Contains” mode, or clear a field.</div>';
  if (!has) return;

  renderStats();
  renderSplitChart();
  renderHistogram();
  renderTimeChart();
  renderTable();
  renderPagination();
  renderCsvNote();
}

/* Never round up to a clean 100%: 306,294 of 306,296 is not "all of them", and
   the two that fall short are exactly the ones worth noticing. */
function verifiedPct(verified, checked) {
  if (!checked) return '--';
  if (verified === checked) return '100%';
  const pct = (verified / checked) * 100;
  return (pct > 99.9 ? '99.9' : pct.toFixed(1)) + '%';
}

function renderStats() {
  const st = STATE.stats;
  const s = st.summary || {};
  const m = METRICS[STATE.metric];
  const vc = STATE.stats.verified_counts || {};
  const verified = vc.verified || 0;
  const checked = Object.values(vc).reduce((a, b) => a + b, 0);
  const suffix = m.unit;

  const tiles = [
    { label: 'Records', value: fmtInt(STATE.total), sub: 'matching this query' },
    { label: 'Median ' + m.short, value: fmt1(s.median) + suffix,
      sub: `IQR ${fmt1(s.p25)}–${fmt1(s.p75)}${suffix}${m.calibrated ? '' : ' · non-calibrated'}` },
    { label: 'Mean ' + m.short, value: fmt1(s.mean) + suffix,
      sub: `range ${fmt1(s.min)}–${fmt1(s.max)}${suffix}${m.calibrated ? '' : ' · non-calibrated'}` },
    { label: 'Not frozen',
      value: st.web_total ? Math.round((st.web_on / st.web_total) * 100) + '%' : '--',
      sub: st.web_total
        ? `${fmtInt(st.web_on)} ran with web search on`
        : 'no records' },
    { label: 'Timestamps verified', value: verifiedPct(verified, checked),
      sub: checked
        ? (verified === checked
            ? `all ${fmtInt(checked)} checked`
            : `${fmtInt(verified)} of ${fmtInt(checked)} checked · ${fmtInt(checked - verified)} not verified`)
        : 'verifying on demand' },
  ];
  $('#stat-row').innerHTML = tiles.map((t) => `
    <div class="stat-tile">
      <div class="label">${esc(t.label)}</div>
      <div class="value">${esc(t.value)}</div>
      <div class="sub">${esc(t.sub)}</div>
    </div>`).join('');
}

function svgEl(w, h) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', w);
  svg.setAttribute('height', h);
  svg.style.width = '100%';
  svg.style.height = 'auto';
  return svg;
}

function make(tag, attrs, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

/* Round the axis to human numbers (1/2/5 x 10^n) instead of maxN/4, so ticks
   read 0 / 20,000 / 40,000 rather than 16,441 / 32,882. */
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

function tooltipFor(host) {
  let tip = host.querySelector('.tooltip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'tooltip';
    host.appendChild(tip);
  }
  return tip;
}

function showTip(tip, host, x, y, html) {
  tip.innerHTML = html;
  tip.classList.add('on');
  const hw = host.clientWidth;
  const tw = tip.offsetWidth;
  let left = x - tw / 2;
  left = Math.max(0, Math.min(left, hw - tw));
  tip.style.left = left + 'px';
  tip.style.top = Math.max(0, y - tip.offsetHeight - 10) + 'px';
}

/* ------------------------------------------------- web on vs off comparison */
/* Only meaningful when no web filter is applied -- with one, every row is in
   the same cohort and there is nothing to compare. The two cohorts differ by
   4x in size, so bars are a share of their own cohort rather than raw counts;
   the n for each is carried in the legend so the weighting stays visible. */
function renderSplitChart() {
  const card = $('#split-card');
  const sp = STATE.stats.split;
  const show = STATE.query.web === 'any' && sp && sp.on.scored > 0 && sp.off.scored > 0;
  card.hidden = !show;
  if (!show) return;

  const host = $('#split-chart');
  host.querySelectorAll('svg').forEach((n) => n.remove());
  const tip = tooltipFor(host);
  const m = METRICS[STATE.metric];

  const SERIES = [
    { key: 'on',  label: 'Web search on — not frozen',  color: 'var(--series-web-on)',  d: sp.on },
    { key: 'off', label: `Web search off — frozen, knowledge to ${KNOWLEDGE_CUTOFF}`,
      color: 'var(--series-web-off)', d: sp.off },
  ];

  $('#split-title').textContent = m.label + ' — web search on vs off';
  $('#split-sub').textContent =
    `${fmtInt(sp.on.n)} not frozen vs ${fmtInt(sp.off.n)} frozen · each bar is a share of its own cohort`;

  const dm = (sp.on.median ?? 0) - (sp.off.median ?? 0);
  $('#split-verdict').innerHTML =
    `median ${m.short} <b>${fmt1(sp.on.median)}${m.unit}</b> on vs <b>${fmt1(sp.off.median)}${m.unit}</b> off` +
    ` · <b>${dm === 0 ? 'no difference' : (dm > 0 ? '+' : '') + fmt1(dm) + m.unit}</b>`;

  const W = 1120, H = 280;
  const pad = { t: 20, r: 16, b: 46, l: 52 };
  const plotH = H - pad.t - pad.b;
  const maxShare = Math.max(...SERIES.flatMap((s) => s.d.share), 1);
  const { ticks: yTicks, top: yTop } = niceTicks(maxShare, 4);
  const longest = Math.max(...yTicks.map((v) => (v.toFixed(0) + '%').length));
  pad.l = Math.max(44, 20 + longest * 7);
  const plotW = W - pad.l - pad.r;
  const svg = svgEl(W, H);

  for (const v of yTicks) {
    const y = pad.t + plotH - (v / yTop) * plotH;
    svg.appendChild(make('line', { x1: pad.l, x2: pad.l + plotW, y1: y, y2: y,
                                   stroke: 'var(--grid)', 'stroke-width': 1 }));
    svg.appendChild(make('text', { x: pad.l - 8, y: y + 4, 'text-anchor': 'end',
                                   'font-size': 11, fill: 'var(--axis-ink)' }, v.toFixed(0) + '%'));
  }

  const slot = plotW / 10;
  const groupGap = 10;                       // space between score bins
  const barGap = 2;                          // 2px surface gap between the pair
  const barW = Math.max(4, (slot - groupGap - barGap) / 2);

  for (let i = 0; i < 10; i++) {
    SERIES.forEach((s, si) => {
      const share = s.d.share[i];
      const h = (share / yTop) * plotH;
      const x = pad.l + i * slot + groupGap / 2 + si * (barW + barGap);
      const y = pad.t + plotH - h;
      const r = Math.min(4, barW / 2, Math.max(0, h));
      const rect = make('rect', { x, y, width: barW, height: Math.max(h, share > 0 ? 1.5 : 0),
                                  rx: r, ry: r, fill: s.color });
      rect.style.cursor = 'crosshair';
      rect.addEventListener('mouseenter', () => showTip(tip, host, x + barW / 2, y,
        `<b>${i * 10}–${i * 10 + 10}${m.unit}</b> · ${s.label}<br>` +
        `<b>${share.toFixed(1)}%</b> of cohort · ${fmtInt(s.d.bins[i])} records`));
      rect.addEventListener('mouseleave', () => tip.classList.remove('on'));
      svg.appendChild(rect);
    });
  }

  svg.appendChild(make('line', { x1: pad.l, x2: pad.l + plotW, y1: pad.t + plotH, y2: pad.t + plotH,
                                 stroke: 'var(--grid)', 'stroke-width': 1 }));
  for (let i = 0; i <= 10; i++) {
    svg.appendChild(make('text', { x: pad.l + i * slot, y: pad.t + plotH + 17, 'text-anchor': 'middle',
                                   'font-size': 11, fill: 'var(--axis-ink)' }, i * 10 + m.unit));
  }
  svg.appendChild(make('text', { x: pad.l + plotW / 2, y: H - 8, 'text-anchor': 'middle',
                                 'font-size': 11, fill: 'var(--axis-ink)' },
    m.label + (m.better === 'lower' ? ' (lower is better)' : ' (higher is better)')));
  svg.appendChild(make('text', { x: 11, y: pad.t + plotH / 2, 'text-anchor': 'middle', 'font-size': 11,
                                 fill: 'var(--axis-ink)', transform: `rotate(-90 11 ${pad.t + plotH / 2})` },
    '% of cohort'));

  host.insertBefore(svg, tip);
  $('#split-legend').innerHTML = SERIES.map((s) =>
    `<span class="legend-item"><span class="legend-swatch" style="background:${s.color}"></span>` +
    `${esc(s.label)} <b style="color:var(--text-muted);font-weight:500">(n=${fmtInt(s.d.n)})</b></span>`).join('');
}

/* --------------------------------------------------------------- histogram */
function renderHistogram() {
  const host = $('#dist-chart');
  host.querySelectorAll('svg').forEach((n) => n.remove());
  const tip = tooltipFor(host);
  const m = METRICS[STATE.metric];
  const bins = STATE.stats.bins;
  const totalN = bins.reduce((a, b) => a + b, 0);

  $('#dist-title').textContent = m.label + ' — distribution';
  $('#dist-sub').textContent = `${fmtInt(totalN)} scored predictions · ${m.blurb || m.better + ' is better'}`;

  const W = 560, H = 260;
  const pad = { t: 18, r: 12, b: 42, l: 46 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const { ticks: yTicks, top: yTop } = niceTicks(Math.max(1, ...bins), 4);
  // widen the gutter to whatever the longest tick label actually needs, so the
  // rotated axis title can sit clear of the numbers instead of on top of them
  const longest = Math.max(...yTicks.map((v) => fmtInt(v).length));
  pad.l = Math.max(46, 22 + longest * 6.2);
  const plotW2 = W - pad.l - pad.r;
  const svg = svgEl(W, H);

  // recessive y grid + labels
  for (const v of yTicks) {
    const y = pad.t + plotH - (v / yTop) * plotH;
    svg.appendChild(make('line', {
      x1: pad.l, x2: pad.l + plotW2, y1: y, y2: y,
      stroke: 'var(--grid)', 'stroke-width': 1,
    }));
    svg.appendChild(make('text', {
      x: pad.l - 8, y: y + 4, 'text-anchor': 'end',
      'font-size': 10, fill: 'var(--axis-ink)',
    }, fmtInt(v)));
  }

  const slot = plotW2 / 10;
  const gap = 2;                    // 2px surface gap between adjacent fills
  const barW = Math.max(6, slot - gap);
  bins.forEach((n, i) => {
    const mid = i * 10 + 5;
    const band = bandFor(STATE.metric, mid) || BANDS[0];
    const h = yTop ? (n / yTop) * plotH : 0;
    const x = pad.l + i * slot + gap / 2;
    const y = pad.t + plotH - h;
    const r = Math.min(4, barW / 2, Math.max(0, h));
    const rect = make('rect', {
      x, y, width: barW, height: Math.max(h, n > 0 ? 1.5 : 0),
      rx: r, ry: r, fill: band.color,
    });
    rect.style.cursor = 'crosshair';
    const pct = totalN ? ((n / totalN) * 100).toFixed(1) : '0.0';
    rect.addEventListener('mouseenter', () => showTip(tip, host,
      x + barW / 2, y,
      `<b>${i * 10}–${i * 10 + 10}${m.unit}</b> · ${band.label}<br><b>${fmtInt(n)}</b> records (${pct}%)`));
    rect.addEventListener('mouseleave', () => tip.classList.remove('on'));
    svg.appendChild(rect);

    if (n === Math.max(...bins) && n > 0) {                       // selective direct label
      svg.appendChild(make('text', {
        x: x + barW / 2, y: y - 6, 'text-anchor': 'middle',
        'font-size': 10, 'font-weight': 600, fill: 'var(--text-secondary)',
      }, fmtInt(n)));
    }
  });

  // x axis
  svg.appendChild(make('line', {
    x1: pad.l, x2: pad.l + plotW2, y1: pad.t + plotH, y2: pad.t + plotH,
    stroke: 'var(--grid)', 'stroke-width': 1,
  }));
  for (let i = 0; i <= 10; i += 2) {
    svg.appendChild(make('text', {
      x: pad.l + i * slot, y: pad.t + plotH + 16, 'text-anchor': 'middle',
      'font-size': 10, fill: 'var(--axis-ink)',
    }, i * 10 + m.unit));
  }
  svg.appendChild(make('text', {
    x: pad.l + plotW2 / 2, y: H - 6, 'text-anchor': 'middle',
    'font-size': 10, fill: 'var(--axis-ink)',
  }, m.label + (m.better === 'lower' ? ' (lower is better)' : ' (higher is better)')));
  svg.appendChild(make('text', {
    x: 10, y: pad.t + plotH / 2, 'text-anchor': 'middle', 'font-size': 10,
    fill: 'var(--axis-ink)', transform: `rotate(-90 10 ${pad.t + plotH / 2})`,
  }, 'records'));

  host.insertBefore(svg, tip);
  $('#dist-legend').innerHTML = BANDS.map((b) =>
    `<span class="legend-item"><span class="legend-swatch" style="background:${b.color}"></span>${b.label}</span>`).join('');
}

/* -------------------------------------------------------------- time chart */
function renderTimeChart() {
  const host = $('#time-chart');
  host.querySelectorAll('svg').forEach((n) => n.remove());
  const tip = tooltipFor(host);
  const m = METRICS[STATE.metric];
  const series = STATE.stats.series || [];
  const sample = STATE.stats.sample || [];

  $('#time-title').textContent = m.label + ' — over time';
  const spanDays = series.length
    ? Math.round((Date.parse(series[series.length - 1].day) - Date.parse(series[0].day)) / 86400000) + 1
    : 0;
  $('#time-sub').textContent =
    `${fmtInt(sample.length)} sampled predictions · daily mean on ${fmtInt(series.length)} active ` +
    `day${series.length === 1 ? '' : 's'} across ${fmtInt(spanDays)}`;

  const W = 560, H = 260;
  const pad = { t: 18, r: 14, b: 42, l: 46 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const svg = svgEl(W, H);

  const times = series.map((d) => Date.parse(d.day + 'T00:00:00Z'));
  const t0 = Math.min(...times), t1 = Math.max(...times);
  const span = Math.max(1, t1 - t0);
  const X = (t) => pad.l + ((t - t0) / span) * plotW;
  const DAY = 86400000;
  const dayW = Math.min(plotW / 3, Math.max(3, (DAY / span) * plotW));
  const Y = (v) => pad.t + plotH - (Math.max(0, Math.min(100, v)) / 100) * plotH;

  for (const v of [0, 25, 50, 75, 100]) {
    svg.appendChild(make('line', {
      x1: pad.l, x2: pad.l + plotW, y1: Y(v), y2: Y(v),
      stroke: 'var(--grid)', 'stroke-width': 1,
    }));
    svg.appendChild(make('text', {
      x: pad.l - 8, y: Y(v) + 4, 'text-anchor': 'end',
      'font-size': 10, fill: 'var(--axis-ink)',
    }, v + m.unit));
  }

  // individual predictions, band-coloured, translucent so density reads
  for (const p of sample) {
    const t = Date.parse(p.t.slice(0, 10) + 'T00:00:00Z');
    if (Number.isNaN(t)) continue;
    const band = bandFor(STATE.metric, p.v) || BANDS[0];
    // jitter within one day's width, not one slot's -- days are unevenly spaced
    const jitter = (((p.id * 2654435761) % 1000) / 1000 - 0.5) * dayW * 0.8;
    svg.appendChild(make('circle', {
      cx: X(t) + jitter, cy: Y(p.v), r: 1.7, fill: band.color,
      'fill-opacity': 0.42,
    }));
  }

  // Daily mean, 2px, over the cloud in neutral ink. The archive has quiet
  // stretches -- weeks with no runs at all -- and joining across one would draw
  // a trend through days that never happened, so the line breaks on any gap
  // wider than a couple of days and lone days are marked with a dot instead.
  const GAP_DAYS = 2;
  let run = [];
  const flush = () => {
    if (run.length > 1) {
      const d = run.map((i, k) => (k ? 'L' : 'M') + X(times[i]).toFixed(1) + ' ' + Y(series[i].mean).toFixed(1)).join(' ');
      svg.appendChild(make('path', {
        d, fill: 'none', stroke: 'var(--trend-ink)', 'stroke-width': 2,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    } else if (run.length === 1) {
      const i = run[0];
      svg.appendChild(make('circle', {
        cx: X(times[i]), cy: Y(series[i].mean), r: 3.2,
        fill: 'var(--trend-ink)', stroke: 'var(--chart-surface)', 'stroke-width': 1.5,
      }));
    }
    run = [];
  };
  for (let i = 0; i < series.length; i++) {
    if (run.length && times[i] - times[run[run.length - 1]] > GAP_DAYS * DAY) flush();
    run.push(i);
  }
  flush();

  // x ticks
  const tickCount = Math.min(5, series.length);
  for (let i = 0; i < tickCount; i++) {
    const t = t0 + (span / Math.max(1, tickCount - 1)) * i;
    const label = new Date(t).toISOString().slice(5, 10);
    svg.appendChild(make('text', {
      x: X(t), y: pad.t + plotH + 16, 'text-anchor': i === 0 ? 'start' : i === tickCount - 1 ? 'end' : 'middle',
      'font-size': 10, fill: 'var(--axis-ink)',
    }, label));
  }
  svg.appendChild(make('text', {
    x: pad.l + plotW / 2, y: H - 6, 'text-anchor': 'middle',
    'font-size': 10, fill: 'var(--axis-ink)',
  }, new Date(t0).toISOString().slice(0, 10) + ' → ' + new Date(t1).toISOString().slice(0, 10)));

  // crosshair + nearest-day tooltip
  const cross = make('line', {
    y1: pad.t, y2: pad.t + plotH, stroke: 'var(--text-muted)',
    'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: 0,
  });
  svg.appendChild(cross);
  const dot = make('circle', {
    r: 4.5, fill: 'var(--trend-ink)', stroke: 'var(--chart-surface)', 'stroke-width': 2, opacity: 0,
  });
  svg.appendChild(dot);

  const hit = make('rect', {
    x: pad.l, y: pad.t, width: plotW, height: plotH, fill: 'transparent',
  });
  hit.style.cursor = 'crosshair';
  hit.addEventListener('mousemove', (ev) => {
    const box = svg.getBoundingClientRect();
    const scale = W / box.width;
    const mx = (ev.clientX - box.left) * scale;
    const tHover = t0 + ((mx - pad.l) / plotW) * span;
    let best = 0, bd = Infinity;
    times.forEach((t, i) => { const d = Math.abs(t - tHover); if (d < bd) { bd = d; best = i; } });
    const s = series[best];
    cross.setAttribute('x1', X(times[best]));
    cross.setAttribute('x2', X(times[best]));
    cross.setAttribute('opacity', 1);
    dot.setAttribute('cx', X(times[best]));
    dot.setAttribute('cy', Y(s.mean));
    dot.setAttribute('opacity', 1);
    const band = bandFor(STATE.metric, s.mean);
    showTip(tip, host, (X(times[best]) / scale), (Y(s.mean) / scale),
      `<b>${esc(s.day)}</b><br>mean <b>${fmt1(s.mean)}${m.unit}</b>${band ? ' · ' + band.label : ''}` +
      `<br>range ${fmt1(s.lo)}–${fmt1(s.hi)}${m.unit} · <b>${fmtInt(s.n)}</b> runs`);
  });
  hit.addEventListener('mouseleave', () => {
    tip.classList.remove('on');
    cross.setAttribute('opacity', 0);
    dot.setAttribute('opacity', 0);
  });
  svg.appendChild(hit);

  host.insertBefore(svg, tip);
  $('#time-legend').innerHTML =
    `<span class="legend-item"><span class="legend-swatch" style="background:var(--trend-ink)"></span>Daily mean (breaks on gaps)</span>` +
    `<span class="legend-item"><span class="legend-swatch" style="background:var(--text-muted);opacity:.5;border-radius:50%"></span>Individual prediction</span>` +
    BANDS.map((b) => `<span class="legend-item"><span class="legend-swatch" style="background:${b.color}"></span>${b.label}</span>`).join('');
}

/* ------------------------------------------------------------------- table */
/* A run that pulled live web results is not frozen: its answer depended on the
   web as it was that day, so it is not reproducible from the record alone. */
function webPill(row) {
  if (row.has_web) {
    const n = row.web_refs;
    const t = 'Ran with web search on' + (n ? ` · ${n} source${n === 1 ? '' : 's'}` : '') +
              ' — not frozen, re-running today could differ';
    return `<span class="pill pill--live" title="${esc(t)}">On${n ? ' · ' + n : ''}</span>`;
  }
  return `<span class="pill pill--muted" title="Model-only run — frozen and reproducible. ` +
         `No web results: the model's knowledge ends ${KNOWLEDGE_CUTOFF}.">Off · knowledge to Jan 2025</span>`;
}

function verifyPill(row) {
  const v = row.verified;
  if (v === 'verified') return `<span class="pill pill--ok" title="${esc(row.verify_detail)}">✓ Verified</span>`;
  if (v === 'unsigned') return `<span class="pill pill--warn" title="No TSA token was stored for this record">⚠ No token</span>`;
  if (v === 'failed') return `<span class="pill pill--bad" title="${esc(row.verify_detail)}">✕ ${esc(row.verify_detail || 'Failed')}</span>`;
  return `<span class="pill pill--muted">Not checked</span>`;
}

function renderTable() {
  const m = METRICS[STATE.metric];
  $('#result-count').textContent =
    `${fmtInt(STATE.total)} record${STATE.total === 1 ? '' : 's'} · each row's timestamp re-verified against its RFC 3161 token`;

  $('#results-body').innerHTML = STATE.rows.map((r) => {
    const band = bandFor('cdr_score', r.cdr_score);
    return `<tr data-id="${r.id}">
      <td class="mono">${esc((r.timestamp || '').replace('T', ' ').slice(0, 19))}</td>
      <td class="mono"><span class="truncate" title="${esc(r.smiles)}">${esc(r.smiles || '--')}</span></td>
      <td><span class="truncate" title="${esc(r.target)}">${esc(r.target || '--')}</span></td>
      <td><span class="truncate truncate--wide" title="${esc(r.indication)}">${esc(r.indication || '--')}</span></td>
      <td class="num">${band ? `<span class="risk-dot" style="background:${band.color}"></span>` : ''}${fmt1(r.cdr_score)}</td>
      <td class="num">${fmtPct(r.tcsp)}</td>
      <td class="num">${fmtPct(r.p1)} / ${fmtPct(r.p2)} / ${fmtPct(r.p3)}</td>
      <td>${webPill(r)}</td>
      <td>${esc(r.bio_verdict || '--')}</td>
      <td>${esc(r.tox_verdict || '--')}</td>
      <td>${esc(r.pk_verdict || '--')}</td>
      <td class="mono"><span class="truncate" title="${esc(r.tsa_fingerprint)}">${esc((r.tsa_fingerprint || '').slice(0, 16))}…</span></td>
      <td>${verifyPill(r)}</td>
    </tr>`;
  }).join('');

  document.querySelectorAll('#results-body tr').forEach((tr) => {
    tr.addEventListener('click', () => openDrawer(tr.dataset.id));
  });

  // Write the arrow into its own span. Assigning th.textContent would replace
  // every child, wiping the calibrated / non-calibrated qualifier markup.
  document.querySelectorAll('th.sortable').forEach((th) => {
    const arrow = th.querySelector('.th-arrow');
    if (!arrow) return;
    arrow.textContent = STATE.sort === th.dataset.sort
      ? (STATE.order === 'asc' ? ' ▲' : ' ▼')
      : '';
  });
}

function renderPagination() {
  const from = STATE.total ? STATE.offset + 1 : 0;
  const to = Math.min(STATE.offset + STATE.limit, STATE.total);
  $('#page-info').textContent = `Showing ${fmtInt(from)}–${fmtInt(to)} of ${fmtInt(STATE.total)}`;
  $('#prev-btn').disabled = STATE.offset === 0;
  $('#next-btn').disabled = to >= STATE.total;
}

function renderCsvNote() {
  const n = STATE.total;
  $('#csv-note').innerHTML = n > 5000
    ? `<div class="banner banner--info">The CSV covers all ${fmtInt(n)} matching records and verifies each
       timestamp as it streams, so a download this large will take a few minutes. It starts immediately and
       writes progressively.</div>`
    : '';
}

/* ------------------------------------------------------------------ drawer */
/* Auxiliary is free text the caller supplied alongside the query -- mechanism of
   action, selectivity, route. It is untrusted input from the same surface that
   carries prompt injection in `target`, so it is escaped and capped like any other
   field, never rendered as markup. Absent on ~99.2% of records, which shows as nan
   rather than a blank row. */
const AUX_MAX = 4000;
function auxCell(v) {
  const s = (v === null || v === undefined) ? '' : String(v).trim();
  if (!s) return '<span class="chart-sub mono">nan</span>';
  const clipped = s.length > AUX_MAX;
  return `<div class="aux-text">${esc(clipped ? s.slice(0, AUX_MAX) : s)}</div>` +
         (clipped ? `<div class="chart-sub">truncated at ${fmtInt(AUX_MAX)} characters of ${fmtInt(s.length)}</div>` : '');
}

/* Which model produced a prediction. The app only began stamping this on
   2026-10-12, when it moved to V2; everything before is V1 -- the model that
   shipped as "MedChem Score V25". An absent value therefore means V1, not
   unknown, which is why it is filled in rather than shown as a blank. */
function modelOf(v) {
  const m = (v === null || v === undefined) ? '' : String(v).trim();
  return m || 'V1';
}

/* Be honest about where the version came from. Only V2 rows were stamped by the
   prediction app; a V1 row carries that value because the archive was filled in
   afterwards, not because anything recorded it at the time. The distinction is
   invisible in the data now, so the drawer says it out loud. */
function modelNote(v) {
  return modelOf(v) === 'V1'
    ? 'Not stamped on the record. The app began recording its model on 2026-10-12 with V2; every prediction before that came from the one model there was, shipped as MedChem Score V25 and now called V1.'
    : 'Stamped on the record by the prediction app at the time of the run.';
}

async function openDrawer(id) {
  const slot = $('#drawer-slot');
  slot.innerHTML = `<div class="drawer-backdrop"><div class="drawer"><div class="loading-note"><span class="spinner"></span> Loading record…</div></div></div>`;
  slot.querySelector('.drawer-backdrop').addEventListener('click', (e) => {
    if (e.target.classList.contains('drawer-backdrop')) slot.innerHTML = '';
  });

  let d;
  try {
    const r = await fetch('/api/row/' + encodeURIComponent(id));
    if (!r.ok) throw new Error('record not found');
    d = await r.json();
  } catch (e) {
    slot.querySelector('.drawer').innerHTML = `<div class="banner banner--error">${esc(e.message)}</div>`;
    return;
  }

  const v = d.verification || {};
  const pill = v.status === 'verified'
    ? `<span class="pill pill--ok">✓ Verified</span>`
    : v.status === 'unsigned'
      ? `<span class="pill pill--warn">⚠ No token stored</span>`
      : `<span class="pill pill--bad">✕ ${esc(v.detail || 'Failed')}</span>`;

  const hasToken = v.status !== 'unsigned';
  const mUrl = `/api/row/${d.id}/manifest.txt`;
  const tUrl = `/api/row/${d.id}/token.tsr`;
  const mFile = `manifest-${d.id}.txt`;
  const tFile = `token-${d.id}.tsr`;

  // The commands below are the ones actually run against this archive, not a
  // sketch: `openssl ts -verify` returns "Verification: OK" on an intact record
  // and fails with "message imprint mismatch" if a single byte of the manifest
  // changes. Nothing here trusts this server -- the token is DigiCert's, and the
  // trust anchor is the reader's own CA bundle.
  const howto = hasToken ? `
    <div class="howto">
      <div class="howto-title">Verify this record yourself</div>
      <p class="howto-lead">
        Nothing below trusts this site. The token is DigiCert's own signature and the trust
        anchor is your machine's CA bundle, so the check works offline and on any computer.
      </p>
      <div class="howto-files">
        <a class="btn btn--secondary" href="#" data-dl="${mUrl}" data-file="${esc(mFile)}">↓ ${esc(mFile)}</a>
        <a class="btn btn--secondary" href="#" data-dl="${tUrl}" data-file="${esc(tFile)}">↓ ${esc(tFile)}</a>
      </div>
      <pre class="code-block" id="verify-cmds"># 1. the manifest is what the fingerprint names
sha256sum ${mFile}
#    expect: ${d.tsa_fingerprint}

# 2. the timestamp token really signs that manifest, and chains to a trusted root
openssl ts -verify -data ${mFile} -in ${tFile} \\
  -CAfile /etc/ssl/certs/ca-certificates.crt
#    expect: Verification: OK

# 3. read what the authority attested
openssl ts -reply -in ${tFile} -text
#    expect: Time stamp: ${esc(opensslTime(v.gen_time) || '(see the record below)')}
#            Serial number: 0x${(v.serial ? BigInt(v.serial).toString(16).toUpperCase() : '')}</pre>
      <div class="howto-foot">
        <button type="button" class="btn btn--secondary" id="copy-cmds">Copy commands</button>
        <span class="chart-sub">
          macOS: swap <code>sha256sum</code> for <code>shasum -a 256</code>. Change one byte of the
          manifest and step 2 fails with <code>message imprint mismatch</code> — that is the point.
        </span>
      </div>
    </div>` : `
    <div class="howto">
      <div class="howto-title">Verify this record yourself</div>
      <p class="howto-lead">
        This record has <b>no timestamp token stored</b>, so there is nothing to verify
        cryptographically — only 2 of the 306,296 records are in this state. You can still
        download the manifest and confirm it hashes to the fingerprint on file.
      </p>
      <div class="howto-files">
        <a class="btn btn--secondary" href="${mUrl}" download>↓ ${esc(mFile)}</a>
      </div>
      <pre class="code-block" id="verify-cmds">sha256sum ${mFile}
#    expect: ${d.tsa_fingerprint}</pre>
      <div class="howto-foot">
        <button type="button" class="btn btn--secondary" id="copy-cmds">Copy commands</button>
      </div>
    </div>`;

  slot.querySelector('.drawer').innerHTML = `
    <div class="drawer-head">
      <div>
        <h2>Record #${esc(d.id)}</h2>
        <div class="chart-sub">${esc((d.timestamp || '').replace('T', ' ').slice(0, 19))}
          <span class="pill pill--muted" style="margin-left:6px" title="${esc(modelNote(d.model_version))}">Model ${esc(modelOf(d.model_version))}</span></div>
      </div>
      <button class="close-btn" id="drawer-close" aria-label="Close">×</button>
    </div>

    ${howto}

    <div class="section-title">Timestamp verification</div>
    <div style="margin-bottom:var(--space-3)">${pill}</div>
    <dl class="kv" style="margin-bottom:var(--space-6)">
      <dt>SHA-256 fingerprint</dt><dd class="mono">${esc(d.tsa_fingerprint || '--')}</dd>
      <dt>Recorded at</dt><dd>${esc(d.tsa_timestamp || '--')}</dd>
      <dt>TSA genTime</dt><dd>${esc(v.gen_time || '--')}</dd>
      <dt>Timestamp authority</dt><dd>${esc(v.tsa || '--')}</dd>
      <dt>Token serial</dt><dd class="mono">${esc(v.serial || '--')}</dd>
      <dt>Trust path</dt><dd>${esc(v.detail || '--')}</dd>
    </dl>

    <div class="section-title">Query</div>
    <dl class="kv" style="margin-bottom:var(--space-6)">
      <dt>SMILES</dt><dd class="mono">${esc(d.smiles || '--')}</dd>
      <dt>Target</dt><dd>${esc(d.target || '--')}</dd>
      <dt>Indication</dt><dd>${esc(d.indication || '--')}</dd>
      <dt title="Free-text mechanistic context submitted with the request. Present on only ~0.8% of records.">Auxiliary</dt>
        <dd>${auxCell(d.auxiliary)}</dd>
    </dl>

    <div class="section-title">Model</div>
    <dl class="kv" style="margin-bottom:var(--space-6)">
      <dt>Version</dt><dd>${esc(modelOf(d.model_version))}${modelOf(d.model_version) === 'V1'
        ? ' <span class="chart-sub">— formerly MedChem Score V25</span>' : ''}</dd>
      <dt>Provenance</dt><dd class="chart-sub">${esc(modelNote(d.model_version))}</dd>
    </dl>

    ${d.web ? `
    <div class="section-title">Web search <span class="pill pill--live" style="margin-left:6px">On · not frozen</span></div>
    <div class="chart-sub">This run consulted live web results, so it is not reproducible from the record alone.</div>
    <dl class="kv" style="margin:var(--space-3) 0 var(--space-3)">
      <dt>Sources</dt><dd>${esc(d.web.reference_count)}</dd>
      <dt>Validated</dt><dd>${esc(d.web.validated === null || d.web.validated === undefined ? '--' : d.web.validated)}</dd>
      ${d.web.error ? `<dt>Error</dt><dd>${esc(d.web.error)}</dd>` : ''}
    </dl>
    ${d.web.summary ? `<pre class="manifest" style="max-height:14rem">${esc(d.web.summary)}</pre>` : ''}
    ${d.web.references.length ? `<ul class="ref-list">${d.web.references.map((x) => {
        const href = safeUrl(x.url);
        const text = esc(x.title || x.url || '(untitled source)');
        return `<li>${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer nofollow">${text}</a>`
                           : text}</li>`;
      }).join('')}</ul>` : ''}
    <div style="height:var(--space-6)"></div>
    ` : `
    <div class="section-title">Web search <span class="pill pill--muted" style="margin-left:6px">Off · frozen</span></div>
    <div class="chart-sub" style="margin-bottom:var(--space-6)">
      Model-only run: reproducible from the signed record alone. Nothing outside the model was
      consulted, so this assessment reflects only what the model knew — its training knowledge
      ends <b>${KNOWLEDGE_CUTOFF}</b>. Anything published after that date is not accounted for here.
    </div>
    `}

    <div class="section-title">Signed manifest</div>
    <div class="chart-sub">This exact text is what the SHA-256 above digests, and what the TSA signed.</div>
    <pre class="manifest">${esc(d.tsa_manifest || '(none)')}</pre>`;

  $('#drawer-close').addEventListener('click', () => { slot.innerHTML = ''; });

  const copyBtn = $('#copy-cmds');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const text = $('#verify-cmds').textContent;
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = 'Copied';
      } catch (e) {
        // clipboard API needs a secure context; fall back to selecting the block
        const r = document.createRange();
        r.selectNodeContents($('#verify-cmds'));
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        copyBtn.textContent = 'Selected — press Ctrl/Cmd+C';
      }
      setTimeout(() => { copyBtn.textContent = 'Copy commands'; }, 2500);
    });
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#drawer-slot').innerHTML = '';
});

/* ------------------------------------------------------------------- wiring */
$('#search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  STATE.query.smiles = $('#f-smiles').value.trim();
  STATE.query.target = $('#f-target').value.trim();
  STATE.query.indication = $('#f-indication').value.trim();
  runSearch();
});

for (const [sel, key, attr] of [['#match-seg', 'match', 'match'],
                                ['#web-seg', 'web', 'web'],
                                ['#smiles-seg', 'smilesMode', 'smilesmode']]) {
  document.querySelectorAll(sel + ' button').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll(sel + ' button').forEach((o) =>
        o.setAttribute('aria-pressed', String(o === b)));
      STATE.query[key] = b.dataset[attr];
      // Re-query at once for a filter the user just flipped, but only when the
      // switch can actually change the result.
      if (key === 'web' || (key === 'smilesMode' && $('#f-smiles').value.trim())) {
        $('#results').setAttribute('aria-busy', 'true');
        STATE.query.smiles = $('#f-smiles').value.trim();
        STATE.query.target = $('#f-target').value.trim();
        STATE.query.indication = $('#f-indication').value.trim();
        runSearch();
      }
    });
  });
}

$('#reset-btn').addEventListener('click', () => {
  $('#f-smiles').value = ''; $('#f-target').value = ''; $('#f-indication').value = '';
  STATE.query = { smiles: '', target: '', indication: '', match: STATE.query.match,
                  web: STATE.query.web, smilesMode: STATE.query.smilesMode };
  runSearch();
});

$('#metric-select').addEventListener('change', (e) => {
  STATE.metric = e.target.value;
  runSearch(true);
});

$('#prev-btn').addEventListener('click', () => {
  STATE.offset = Math.max(0, STATE.offset - STATE.limit);
  runSearch(true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
$('#next-btn').addEventListener('click', () => {
  STATE.offset += STATE.limit;
  runSearch(true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

document.querySelectorAll('th.sortable').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.sort;
    if (STATE.sort === key) STATE.order = STATE.order === 'asc' ? 'desc' : 'asc';
    else { STATE.sort = key; STATE.order = key === 'timestamp' ? 'desc' : 'asc'; }
    runSearch(true);
  });
});

$('#csv-btn').addEventListener('click', () => {
  // Fetched with the key in a header and saved from a blob (gate.js).
  window.keyedDownload('/api/export.csv?' + qs({ sort: STATE.sort, order: STATE.order }));
});

// Nothing loads until the API key has been accepted.
(window.authReady || Promise.resolve()).then(boot);
