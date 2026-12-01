/* Pipeline leaderboard — the live roster, rated head to head.
 *
 * The whole board arrives in one request and every filter here is a VIEW: rows
 * are hidden, never re-ranked. Rank, tier and interval are computed once at
 * ingest against the full field, because a rating is a statement about the whole
 * board — recomputing it over "Phase 2 oncology only" would answer a different
 * question under the same number. The counts on the toggles come from the full
 * dataset for the same reason.
 *
 * The page reads the roster file's own score column and nothing else; it never
 * touches the archive. Changing the board is a command-line job,
 * `leaderboard/build_leaderboard.py --csv <file>`.
 */

const $ = (s) => document.querySelector(s);
const fmtInt = (n) => (n === null || n === undefined ? '--' : n.toLocaleString('en-US'));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* FastAPI reports validation errors as an array of objects; assigning one
   straight into a string renders "[object Object]" and hides the reason. */
function detailText(d) {
  if (typeof d === 'string') return d;
  if (Array.isArray(d)) return d.map((x) => x.msg || JSON.stringify(x)).join('; ');
  if (d && typeof d === 'object') return d.msg || JSON.stringify(d);
  return '';
}

const STATE = {
  rows: [], meta: {},
  view: 'all', phase: 'all', area: 'all', window: 'all',
  expanded: false,
};

/* How many rows are shown before the "Show n more programs" toggle. */
const COLLAPSED_ROWS = 4;

/* ------------------------------------------------------------------- dates */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseDay(s) {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function today() {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
}

function quarterOf(s) {
  const d = parseDay(s);
  if (!d) return s || '—';
  return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
}

function longDate(s) {
  const d = parseDay(s);
  if (!d) return s || '—';
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

function monthsBetween(from, to) {
  return (to.getUTCFullYear() - from.getUTCFullYear()) * 12
       + (to.getUTCMonth() - from.getUTCMonth())
       + (to.getUTCDate() - from.getUTCDate()) / 30.44;
}

/* "in ~7 months" / "3 months ago". Deliberately vague: several of these dates
   are a bare quarter that the file resolved to its first day, so a day-accurate
   countdown would claim precision the date does not have.

   A trial the sheet still calls ongoing whose expected date has passed is
   OVERDUE, not finished. Two on this roster are. Saying "16 days ago" there
   would read as a result that has landed -- and "overdue by ~N months" next to
   a named sponsor reads as the sponsor's fault, when the date was only ever our
   sheet's expectation. readoutCell says the neutral thing instead. */
function relativeTime(s, status) {
  const d = parseDay(s);
  if (!d) return '';
  const m = monthsBetween(today(), d);
  const n = Math.abs(m);
  const unit = n < 1 ? `${Math.max(1, Math.round(n * 30.44))} days`
             : n < 24 ? `${Math.round(n)} month${Math.round(n) === 1 ? '' : 's'}`
             : `${(n / 12).toFixed(1)} years`;
  if (m >= 0) return `in ~${unit}`;
  return status === 'upcoming' ? 'expected date passed' : `${unit} ago`;
}

/* ------------------------------------------------------------------- cells */

function rankCell(r, total, shared) {
  if (r.rank === null || r.rank === undefined) return '<div class="lb-rank-num">—</div>';
  return `<div class="lb-rank-line"><span class="lb-rank-num">${r.rank}</span>` +
         `<span class="lb-rank-of">of ${total}</span></div>` +
         (shared ? '<span class="lb-shared" title="Intervals overlap, so these programs share a rank">shared</span>' : '');
}

/* The target line is the short label classify.mechanism() cuts from the
   Target/Class paragraph at a clause boundary; the paragraph itself, verbatim,
   is the line's tooltip. */
/* A generic name typed all lower case ("brepocitinib") reads as a typo at
   the head of a row, so its first letter is capitalised for display. A name
   with any capital already ("(Z)-endoxifen", "KIO-301") is left exactly as
   written: the casing is part of the name. */
function displayName(name) {
  const n = name || '';
  return /[A-Z]/.test(n) ? n : n.charAt(0).toUpperCase() + n.slice(1);
}

function drugCell(r) {
  const ind = r.indication_plain || r.indication_short || r.indication || '—';
  // The drug leads, as the team asked: it is the thing being ranked. The
  // indication follows, then the short target label, whose full Target/Class
  // text stays one hover away, verbatim.
  const label = r.mechanism || r.target;
  const mech = label
    ? `<div class="lb-line2 lb-mech" title="${esc(r.target || '')}">${esc(label)}</div>` : '';
  return `<div class="lb-line1 lb-drugname">${esc(displayName(r.name))}</div>
          <div class="lb-indication" title="${esc(r.indication || '')}">${esc(ind)}</div>${mech}`;
}

function sponsorCell(r) {
  if (!r.sponsor) return '<div class="lb-line2">unknown sponsor</div>';
  const name = r.sponsor_short || r.sponsor;
  // No ticker badge: next to a ranking it reads as a trading signal.
  const chip = '';
  // The Source cell can hold a press release and registry links side by side
  // ("<news url> ; <registry url> ; ..."), so links are built from the trial
  // IDs, never taken from the cell whole. A program approved on several trials
  // (tavapadon: TEMPO-1, -2 and -3) shows every one of them.
  const ncts = r.registry === 'ClinicalTrials.gov'
    ? [...new Set((r.source_url || '').match(/NCT\d{8}/g) || [r.trial_id])] : [];
  const ctis = r.registry && !ncts.length
    ? (r.source_url || '').split(/\s*;\s*/).find((u) => /ctis|clinicaltrials/i.test(u)) || '' : '';
  const link = (href, text) =>
    `<a class="lb-nct" href="${esc(href)}" target="_blank" rel="noopener" title="${esc(r.registry || '')}">${esc(text)}</a>`;
  const id = !r.trial_id
    ? '<div class="lb-line2 lb-oneline">Registry link unavailable</div>'
    : ncts.length
      ? `<div class="lb-ids">${ncts.map((n) => link(`https://clinicaltrials.gov/study/${n}`, n)).join(' ')}</div>`
      : ctis
        ? `<div class="lb-oneline">${link(ctis, r.trial_id)}</div>`
        : `<div class="lb-line2 lb-oneline" title="${esc(r.registry || '')}">${esc(r.trial_id)}</div>`;
  return `<div class="lb-line1 lb-line1--plain lb-sponsor" title="${esc(r.sponsor)} — sponsor from ${esc(r.sponsor_source || '')}">${esc(name)}${chip}</div>${id}`;
}

/* A settled call shows its outcome where the phase would be, from the sheet's
   Status column. Only the word: the reason stays in the sheet.

   The rule is about the trial being tracked: a readout that missed its primary
   endpoints is "Failed", even if the sponsor carries on (MN-001) or stops
   afterwards (navacaprant). A program the sponsor ended WITHOUT such a readout
   (BMS-986365, stopped at an interim look) is "Discontinued": calling that a
   failed trial would be a claim the record does not support. */
const MISSED_READOUT = /fail(?:ed)? to meet|missed|did not (?:meet|achieve)|not (?:statistically )?significant/i;

function outcomeOf(r) {
  if (r.readout_status !== 'result') return null;
  if (/approv/i.test(r.status || '')) return 'approved';
  if (/fail/i.test(r.status || '')) {
    if (MISSED_READOUT.test(r.event || '')) return 'failed';
    return /discontinu|terminat/i.test(r.event || '') ? 'discontinued' : 'failed';
  }
  return null;
}

const OUTCOME_LABEL = { approved: 'Approved', failed: 'Failed', discontinued: 'Discontinued' };

function phaseCell(r) {
  const out = outcomeOf(r);
  if (out) {
    return `<span class="lb-chip lb-chip--phase lb-chip--${out}">${OUTCOME_LABEL[out]}</span>`;
  }
  if (!r.phase_short) {
    return `<span class="chart-sub" title="${esc(r.highest_phase || 'no phase recorded')}">—</span>`;
  }
  return `<span class="lb-chip lb-chip--phase" title="${esc(r.highest_phase || '')}">${esc(r.phase_short)}</span>`;
}

/* A quarter-start date is shown as the whole quarter (see milestoneDate), so it
   is overdue only once that quarter has ended: "Q4 2026" beside "date has
   passed" in October read as a contradiction. */
function isOverdue(r) {
  let d = parseDay(r.catalyst_date);
  if (!d || r.readout_status !== 'upcoming') return false;
  if (d.getUTCDate() === 1 && d.getUTCMonth() % 3 === 0) {
    d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 3, 0));
  }
  return monthsBetween(today(), d) < 0;
}

/* A readout 30 days out or less is the one worth noticing, so line 2 takes the
   page's existing emphasis. Overdue keeps its own treatment. */
function isSoon(r) {
  const d = parseDay(r.catalyst_date);
  if (!d || r.readout_status !== 'upcoming') return false;
  const m = monthsBetween(today(), d);
  return m >= 0 && m <= 30 / 30.44;
}

/* A date on the first day of a quarter may be a bare quarter the file resolved
   to its first day, so it is shown as the quarter; any other date as its month. */
function milestoneDate(s) {
  const d = parseDay(s);
  if (!d) return s || '—';
  return d.getUTCDate() === 1 && d.getUTCMonth() % 3 === 0
    ? quarterOf(s) : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/* Where the date comes from, as a short label: never the sheet's own sentence,
   which for a settled call is an account of why it was approved or failed. The
   legend explains that a registry date is not a results date. */
function milestoneSource(r) {
  const ev = r.event || '';
  if (/^Trial primary completion/i.test(ev)) return 'Registry primary completion';
  if (/^Trial completion/i.test(ev)) return 'Registry trial completion';
  const agency = /\bFDA\b|Food and Drug/i.test(ev) ? 'FDA' : /\bEMA\b/i.test(ev) ? 'EMA' : '';
  if (r.readout_status === 'result') {
    if (outcomeOf(r) === 'approved') return agency ? `${agency} approval` : 'Approval';
    if (outcomeOf(r) === 'discontinued') return 'Sponsor announcement';
    if (outcomeOf(r) === 'failed') return 'Trial readout';
    return 'Company announcement';
  }
  if (/submission|filing/i.test(ev)) return `Sponsor guidance: ${agency ? agency + ' ' : ''}submission`;
  if (/topline/i.test(ev)) return 'Sponsor guidance: topline data';
  return ev ? 'Sponsor guidance' : '';
}

const isRegistryDate = (r) => /^Trial (primary )?completion/i.test(r.event || '');

/* No countdown on a registry date. It marks the planned end of data collection,
   not an announcement, and the registry gives only a month or a quarter, so a
   count in days would claim a precision the date does not have. A registry date
   that has passed is still worth flagging, but without a number. */
function readoutCell(r) {
  if (!r.catalyst_date) return '<span class="chart-sub">—</span>';
  const registry = isRegistryDate(r);
  const flag = isOverdue(r)
    ? `<div class="lb-line2 lb-overdue">${registry ? 'Awaiting results'
                                                   : 'Expected date passed · no result reported'}</div>`
    : isSoon(r) && !registry
      ? `<div class="lb-line2 lb-soon">${esc(relativeTime(r.catalyst_date, r.readout_status))}</div>` : '';
  const label = milestoneSource(r);
  const source = label ? `<div class="lb-line2">${esc(label)}</div>` : '';
  return `<div class="lb-line1 lb-line1--plain" title="${esc(r.catalyst_date)}">${esc(milestoneDate(r.catalyst_date))}</div>
          ${source}${flag}`;
}

function ratingCell(r) {
  if (r.elo === null || r.elo === undefined) return '<span class="chart-sub">not rated</span>';
  const sigma = r.elo_sd === null || r.elo_sd === undefined ? null : Math.round(r.elo_sd * 2);
  return `<div><span class="lb-rating">${Math.round(r.elo)}</span>` +
         (sigma === null ? '' : `<span class="lb-sigma">±${sigma}</span>`) + '</div>';
}

/* ----------------------------------------------------------- interval chart
   One axis shared by every row, so the eye compares positions rather than bar
   lengths. The ticks are the field's own range rounded outwards, with the
   tournament's baseline marked: ratings are zero-sum, so 1000 is where an
   average trial sits and distance from it is the whole message. A fixed
   1000–2000 axis would put most of this field off the left end. */

const AXIS = { lo: 0, hi: 1, baseline: 1000 };

function axisFrom(rows) {
  const los = rows.map((r) => r.elo_lo).filter((v) => v !== null && v !== undefined);
  const his = rows.map((r) => r.elo_hi).filter((v) => v !== null && v !== undefined);
  if (!los.length) return;
  // Rounded to 25 rather than 50: the field spans ~300 points, so the coarser
  // step wasted a tenth of the track on empty margin and flattened the gaps.
  const step = 25;
  AXIS.lo = Math.floor(Math.min(...los, AXIS.baseline) / step) * step;
  AXIS.hi = Math.ceil(Math.max(...his, AXIS.baseline) / step) * step;
}

function axisPct(v) {
  if (v === null || v === undefined || AXIS.hi <= AXIS.lo) return 0;
  return Math.max(0, Math.min(100, ((v - AXIS.lo) / (AXIS.hi - AXIS.lo)) * 100));
}

function axisHead() {
  return `<div class="lb-axis-head">
      <span class="lb-axis-tick" style="left:0%">${AXIS.lo}</span>
      <span class="lb-axis-tick lb-axis-tick--mid lb-axis-tick--base" style="left:${axisPct(AXIS.baseline)}%">${AXIS.baseline}</span>
      <span class="lb-axis-tick lb-axis-tick--end" style="left:100%">${AXIS.hi}</span>
    </div>`;
}

/* The interval is drawn, not just printed. Most neighbouring trials on this
   board overlap, and a bare ranking hides that; a whisker that visibly reaches
   the row above says "these two are not separated" without any arithmetic. */
function intervalCell(r) {
  if (r.elo === null || r.elo === undefined) return '';
  const has = r.elo_lo !== null && r.elo_lo !== undefined;
  const mid = axisPct(r.elo);
  const lo = has ? axisPct(r.elo_lo) : mid;
  const hi = has ? axisPct(r.elo_hi) : mid;
  const title = has ? `${r.elo} Elo, 95% interval ${r.elo_lo}–${r.elo_hi}` : `${r.elo} Elo`;
  return `<div class="lb-axis" title="${esc(title)}">
      <span class="lb-axis-rule"></span>
      <span class="lb-axis-base" style="left:${axisPct(AXIS.baseline)}%"></span>
      <span class="lb-axis-ci" style="left:${lo}%;width:${Math.max(1.2, hi - lo)}%"></span>
      <span class="lb-axis-dot" style="left:${mid}%"></span>
    </div>`;
}

/* ----------------------------------------------------------------- filters */

function inWindow(r) {
  if (STATE.window === 'all') return true;
  const d = parseDay(r.catalyst_date);
  if (!d) return false;
  const m = monthsBetween(today(), d);
  // The window runs forward for Upcoming and backward for Results. Upcoming has
  // no lower bound on purpose: a trial whose expected date has passed while the
  // sheet still calls it ongoing is overdue, and hiding it from every window but
  // "All" would drop exactly the readouts that are nearest.
  // Under All, each row takes the direction of its own status.
  return r.readout_status === 'result' ? (m <= 0 && m >= -Number(STATE.window))
                                       : (m <= Number(STATE.window));
}

function visible(r) {
  if (STATE.view !== 'all' && r.readout_status !== STATE.view) return false;
  if (STATE.phase !== 'all' && r.phase_short !== STATE.phase) return false;
  if (STATE.area !== 'all' && r.therapeutic_area !== STATE.area) return false;
  return inWindow(r);
}

/* ------------------------------------------------------------------ render */

/* The readout window runs forward for Upcoming and backward for Results, so the
   control is relabelled rather than left reading "Next 12 months" over a column
   of rows dated "16 days ago". */
function syncWindowLabels() {
  // Under All the window runs both ways, and says so: "Within 12 months" over
  // a column of past dates read as a mistake.
  const dir = { all: 'past or next', result: 'last', upcoming: 'next' }[STATE.view];
  document.querySelectorAll('#window-select option').forEach((o) => {
    // The label lives inside the control, so the prefix has to be rewritten
    // with it rather than sitting in a separate caption. Under All the window
    // runs both ways: forward for open calls, back for settled ones.
    o.textContent = o.value === 'all'
      ? 'Milestones: any date'
      : `Milestones: ${dir} ${o.value} months`;
  });
}

function render() {
  const all = STATE.rows;
  const ros = STATE.meta.roster || {};
  syncWindowLabels();

  // Counts come from the whole board, never from the filtered view.
  $('#n-all').textContent = all.length;
  $('#n-upcoming').textContent = all.filter((r) => r.readout_status === 'upcoming').length;
  $('#n-result').textContent = all.filter((r) => r.readout_status === 'result').length;
  $('#n-settled').textContent = $('#n-result').textContent;


  const rows = all.filter(visible);
  const shownRows = STATE.expanded ? rows : rows.slice(0, COLLAPSED_ROWS);

  // Three numbers, so they reconcile on their face: shown + "show n more"
  // = matching, and matching <= the board.
  $('#caption-left').innerHTML =
    `<b>Showing ${fmtInt(shownRows.length)} of ${fmtInt(rows.length)} matching programs</b> ` +
    `(${fmtInt(all.length)} on the board). Programs in every phase are ranked against one ` +
    `another, so gaps in rank mean others are filtered out.`;
  // No rank-change comparison: the table does not show rank changes, so naming
  // a comparison date only raised the question of what it compared.
  const updated = esc(longDate((ros.ingested_at || '').slice(0, 10)));
  // Not "sponsors checked against registries": some sponsors come from the
  // sheet's own Sponsor column, so only the trial links are checked here.
  $('#caption-right').innerHTML = `Board updated ${updated} · Trial links checked ${updated}`;

  // A rank is shared when another program anywhere on the board holds it, not
  // just another visible one: the rank is a board-wide fact and a filter must
  // not be able to make it look exclusive.
  const held = new Map();
  for (const r of all) if (r.rank !== null) held.set(r.rank, (held.get(r.rank) || 0) + 1);

  $('#roster-body').innerHTML = shownRows.map((r) => `
    <tr>
      <td class="lb-rank">${rankCell(r, all.length, (held.get(r.rank) || 0) > 1)}</td>
      <td>${drugCell(r)}</td>
      <td>${sponsorCell(r)}</td>
      <td>${phaseCell(r)}</td>
      <td>${readoutCell(r)}</td>
      <td class="lb-rating-cell">${ratingCell(r)}</td>
      <td>${intervalCell(r)}</td>
    </tr>`).join('')
    || `<tr><td colspan="7" class="empty">No programs match these filters.</td></tr>`;

  const hidden = rows.length - shownRows.length;
  const btn = $('#more-btn');
  if (!hidden && !STATE.expanded) {
    btn.hidden = true;
  } else {
    btn.hidden = false;
    btn.textContent = STATE.expanded
      ? 'Show fewer \u25B4'
      : `Show ${fmtInt(hidden)} more program${hidden === 1 ? '' : 's'} \u25BE`;
  }

  // The axis legend belongs with the column it labels, so it rides in the head.
  const th = document.querySelectorAll('.lb-table--board thead th');
  if (th.length) {
    th[th.length - 1].innerHTML = `Confidence range <span class="lb-info" aria-hidden="true">ⓘ</span>${axisHead()}`;
    th[th.length - 1].title = '95% interval: the 2.5th to 97.5th percentile of the rating across 200 '
      + 'reruns of the tournament on resampled matchups. Uncertainty in the rating, not a '
      + 'probability of approval.';
  }
}

/* -------------------------------------------------------------------- load */

/* Empty when this app serves the page itself. The copy published on
   www.saisho.ai/leaderboard/ is a static file on GitHub Pages, so
   tools/deploy_saisho.sh sets this to the HTTPS API host that fronts :4006. */
const API_BASE = window.LEADERBOARD_API || '';

async function load() {
  try {
    const r = await fetch(`${API_BASE}/api/leaderboard/roster?web=frozen`);
    const d = await r.json();
    if (!r.ok) throw new Error(detailText(d.detail) || `leaderboard failed (${r.status})`);
    STATE.rows = d.rows;
    STATE.meta = d;
    axisFrom(d.rows);

    const areas = [...new Set(d.rows.map((x) => x.therapeutic_area).filter(Boolean))].sort();
    $('#area-select').innerHTML =
      '<option value="all">Therapeutic area: All</option>' +
      areas.map((a) => `<option value="${esc(a)}">Therapeutic area: ${esc(a)}</option>`).join('');

    $('#roster-error').innerHTML = '';
    $('#roster-note').innerHTML = d.unrated
      ? `<div class="banner banner--info"><b>${fmtInt(d.unrated)}</b> of ${fmtInt(d.total)} ` +
        `${d.unrated === 1 ? 'program has' : 'programs have'} no rating, because the roster file has ` +
        `no usable score for ${d.unrated === 1 ? 'it' : 'them'}. Fix the cell in the file and ` +
        `ingest it again.</div>`
      : '';
    render();
  } catch (e) {
    $('#roster-error').innerHTML = `<div class="banner banner--error">${esc(e.message)}</div>`;
    $('#roster-body').innerHTML = '';
  }
}

/* ------------------------------------------------------------------ wiring */

for (const [sel, key, attr] of [['#view-seg', 'view', 'view']]) {
  document.querySelectorAll(sel + ' button').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll(sel + ' button').forEach((o) =>
        o.setAttribute('aria-pressed', String(o === b)));
      STATE[key] = b.dataset[attr];
      STATE.expanded = false;     // a new filter is a new list, not a longer one
      render();
    });
  });
}

for (const [sel, key] of [['#phase-select', 'phase'], ['#area-select', 'area'],
                          ['#window-select', 'window']]) {
  $(sel).addEventListener('change', (e) => {
    STATE[key] = e.target.value;
    STATE.expanded = false;
    render();
  });
}

$('#more-btn').addEventListener('click', () => {
  STATE.expanded = !STATE.expanded;
  render();
});

(window.authReady || Promise.resolve()).then(load);
