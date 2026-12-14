/* Usage page: a world map of where requests originate, plus totals.
 *
 * The map is drawn from /static/world.json (Natural Earth, simplified at build
 * time) on an equirectangular projection -- no tile server, no CDN, nothing
 * fetched from outside. One measure is encoded, so circle area carries it and a
 * size legend explains the scale; the country table underneath is the same data
 * in a form a screen reader can read.
 */

const $ = (s) => document.querySelector(s);
const fmtInt = (n) => (n === null || n === undefined ? '--' : n.toLocaleString('en-US'));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATE = { days: 0, data: null, world: null, pmax: 1 };

// Latitude window: the poles are empty and Antarctica wastes a third of the
// frame, so the map is cropped to where people actually are.
const LAT_TOP = 83, LAT_BOTTOM = -56;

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

async function boot() {
  try {
    STATE.world = await (await fetch((window.DB_BASE || '') + '/static/world.json')).json();
  } catch (e) {
    STATE.world = { countries: [] };
  }
  load();
}

async function load() {
  try {
    const q = STATE.days ? '?days=' + STATE.days : '';
    STATE.data = await (await fetch('/api/usage' + q)).json();
    $('#error-slot').innerHTML = '';
    render();
  } catch (e) {
    $('#error-slot').innerHTML = `<div class="banner banner--error">${esc(e.message)}</div>`;
  }
}

function render() {
  const d = STATE.data;
  const mapped = d.countries.reduce((a, c) => a + c.hits, 0);

  $('#period-note').textContent = d.first
    ? `${new Date(d.first * 1000).toISOString().slice(0, 16).replace('T', ' ')} → ` +
      `${new Date(d.last * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
    : 'no requests recorded yet';

  $('#stat-row').innerHTML = [
    { label: 'Searches', value: fmtInt(d.searches ?? d.total_requests),
      sub: 'queries against the archive' },
    { label: 'Unique IPs', value: fmtInt(d.unique_ips), sub: 'distinct addresses' },
    { label: 'Countries', value: fmtInt(d.countries.length), sub: 'with at least one query' },
    { label: 'Busiest', value: d.countries.length ? esc(d.countries[0].name) : '--',
      sub: d.countries.length ? `${fmtInt(d.countries[0].hits)} queries` : 'nothing yet' },
  ].map((t) => `<div class="stat-tile"><div class="label">${esc(t.label)}</div>
      <div class="value" style="${t.label === 'Busiest' ? 'font-size:1.25rem;line-height:1.35' : ''}">${t.value}</div>
      <div class="sub">${t.sub}</div></div>`).join('');

  const cities = new Set((d.points || []).filter((p) => p.city).map((p) => p.cc + '/' + p.city)).size;
  const parts = [`${fmtInt(mapped)} located`];
  if (cities) parts.unshift(`${fmtInt(cities)} ${cities === 1 ? 'place' : 'places'}`);
  if (d.local && d.local.hits) parts.push(`${fmtInt(d.local.hits)} from this machine`);
  if (d.unknown_hits) parts.push(`${fmtInt(d.unknown_hits)} not resolvable`);
  $('#map-sub').textContent = parts.join(' · ');

  drawMap();
  drawTimeline();

  const pts = d.points || [];
  if (pts.length) {
    $('#places-head').textContent = 'Place';
    $('#country-body').innerHTML = pts.map((p) => `<tr>
        <td>${esc([p.city, p.region && p.region !== p.city ? p.region : null, p.country]
                    .filter(Boolean).join(', ') || p.country || '--')}</td>
        <td class="num">${fmtInt(p.hits)}</td>
        <td class="num">${fmtInt(p.ips)}</td></tr>`).join('');
    return;
  }
  $('#places-head').textContent = 'Country';
  $('#country-body').innerHTML = d.countries.length
    ? d.countries.map((c) => `<tr>
        <td>${esc(c.name || c.cc)}</td>
        <td class="num">${fmtInt(c.hits)}</td>
        <td class="num">${fmtInt(c.ips)}</td></tr>`).join('')
    : `<tr><td colspan="3" class="chart-sub" style="padding:var(--space-4)">No located requests yet.</td></tr>`;

  $('#path-body').innerHTML = d.top_paths.map((p) => `<tr>
      <td class="mono"><span class="truncate truncate--wide">${esc(p.path)}</span></td>
      <td class="num">${fmtInt(p.hits)}</td></tr>`).join('');
}

function drawMap() {
  const host = $('#map');
  host.querySelectorAll('svg').forEach((n) => n.remove());
  const tip = tooltipFor(host);

  const W = 960;
  const H = Math.round(W * (LAT_TOP - LAT_BOTTOM) / 360);
  const svg = make('svg', { viewBox: `0 0 ${W} ${H}` });
  svg.style.width = '100%';
  svg.style.height = 'auto';

  const X = (lon) => ((lon + 180) / 360) * W;
  const Y = (lat) => ((LAT_TOP - lat) / (LAT_TOP - LAT_BOTTOM)) * H;

  const byIso = {};
  for (const c of STATE.data.countries) if (c.cc) byIso[c.cc] = c;
  const max = Math.max(1, ...STATE.data.countries.map((c) => c.hits));

  svg.appendChild(make('rect', { x: 0, y: 0, width: W, height: H, fill: 'var(--map-sea)' }));

  for (const c of (STATE.world.countries || [])) {
    const hit = c.iso && byIso[c.iso];
    for (const ring of c.r) {
      const d = ring.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join(' ') + ' Z';
      const path = make('path', {
        d, fill: hit ? 'var(--map-land-on)' : 'var(--map-land)',
        stroke: 'var(--map-stroke)', 'stroke-width': 0.5,
      });
      if (hit) {
        path.style.cursor = 'crosshair';
        path.addEventListener('mouseenter', () => showTip(tip, host, X(c.c[0]), Y(c.c[1]),
          `<b>${esc(hit.name || c.name)}</b><br>${fmtInt(hit.hits)} requests · ${fmtInt(hit.ips)} unique IPs`));
        path.addEventListener('mouseleave', () => tip.classList.remove('on'));
      }
      svg.appendChild(path);
    }
  }

  // One dot per place, at its own coordinates -- so two cities in the same
  // country are two dots, not one averaged blob. Falls back to country
  // centroids when the city database is absent.
  let places = (STATE.data.points || []).map((p) => ({
    lon: p.lon, lat: p.lat, hits: p.hits, ips: p.ips,
    title: [p.city, p.region && p.region !== p.city ? p.region : null, p.country]
             .filter(Boolean).join(', ') || p.country || 'Unknown',
  }));
  if (!places.length) {
    places = (STATE.world.countries || [])
      .filter((c) => c.iso && byIso[c.iso])
      .map((c) => ({ lon: c.c[0], lat: c.c[1], hits: byIso[c.iso].hits,
                     ips: byIso[c.iso].ips, title: byIso[c.iso].name || c.name }));
  }

  // Circle area is proportional to request count, so radius goes as the square
  // root -- scaling radius directly would exaggerate the busiest place.
  const R = 22;
  const pmax = Math.max(1, ...places.map((p) => p.hits));
  places.sort((a, b) => b.hits - a.hits);            // big first, so small sit on top
  for (const p of places) {
    const r = Math.max(3, Math.sqrt(p.hits / pmax) * R);
    const cx = X(p.lon), cy = Y(p.lat);
    const dot = make('circle', {
      cx, cy, r, fill: 'var(--map-dot)', 'fill-opacity': 0.72,
      stroke: 'var(--chart-surface)', 'stroke-width': 1.25,
    });
    dot.style.cursor = 'crosshair';
    dot.addEventListener('mouseenter', () => showTip(tip, host, cx, cy - r,
      `<b>${esc(p.title)}</b><br>${fmtInt(p.hits)} queries · ${fmtInt(p.ips)} unique IPs`));
    dot.addEventListener('mouseleave', () => tip.classList.remove('on'));
    svg.appendChild(dot);
  }
  STATE.pmax = pmax;

  host.insertBefore(svg, tip);

  const ticks = [STATE.pmax, Math.round(STATE.pmax / 4)]
    .filter((v, i, a) => v > 0 && a.indexOf(v) === i);
  $('#map-legend').innerHTML = ticks.map((v) => {
    const r = Math.max(3, Math.sqrt(v / STATE.pmax) * R) * 0.5;
    return `<span class="legend-item">
      <span style="display:inline-block;width:${r * 2}px;height:${r * 2}px;border-radius:50%;
                   background:var(--map-dot);opacity:.78"></span>${fmtInt(v)}</span>`;
  }).join('') || '';
}

function drawTimeline() {
  const host = $('#timeline');
  host.querySelectorAll('svg').forEach((n) => n.remove());
  const tip = tooltipFor(host);
  const series = STATE.data.timeline || [];
  $('#time-sub').textContent = series.length
    ? `${fmtInt(series.length)} day${series.length === 1 ? '' : 's'} with queries`
    : 'nothing recorded yet';
  if (!series.length) return;

  const W = 960, H = 200, pad = { t: 14, r: 12, b: 34, l: 56 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const svg = make('svg', { viewBox: `0 0 ${W} ${H}` });
  svg.style.width = '100%'; svg.style.height = 'auto';

  const max = Math.max(...series.map((s) => s.hits));
  const step = Math.pow(10, Math.floor(Math.log10(Math.max(max / 4, 1))));
  const niceStep = [1, 2, 2.5, 5, 10].map((m) => m * step).find((v) => v >= max / 4) || step * 10;
  const top = Math.ceil(max / niceStep) * niceStep;

  for (let v = 0; v <= top + niceStep / 2; v += niceStep) {
    const y = pad.t + plotH - (v / top) * plotH;
    svg.appendChild(make('line', { x1: pad.l, x2: pad.l + plotW, y1: y, y2: y,
                                   stroke: 'var(--grid)', 'stroke-width': 1 }));
    svg.appendChild(make('text', { x: pad.l - 8, y: y + 4, 'text-anchor': 'end',
                                   'font-size': 11, fill: 'var(--axis-ink)' }, fmtInt(Math.round(v))));
  }

  const slot = plotW / series.length;
  const barW = Math.max(2, Math.min(34, slot - 2));
  series.forEach((s, i) => {
    const h = (s.hits / top) * plotH;
    const x = pad.l + i * slot + (slot - barW) / 2;
    const y = pad.t + plotH - h;
    const r = Math.min(4, barW / 2, Math.max(0, h));
    const rect = make('rect', { x, y, width: barW, height: Math.max(h, 1.5), rx: r, ry: r,
                                fill: 'var(--map-dot)' });
    rect.style.cursor = 'crosshair';
    rect.addEventListener('mouseenter', () => showTip(tip, host, x + barW / 2, y,
      `<b>${esc(s.day)}</b><br>${fmtInt(s.hits)} queries · ${fmtInt(s.ips)} unique IPs`));
    rect.addEventListener('mouseleave', () => tip.classList.remove('on'));
    svg.appendChild(rect);
  });

  const every = Math.max(1, Math.ceil(series.length / 8));
  series.forEach((s, i) => {
    if (i % every && i !== series.length - 1) return;
    svg.appendChild(make('text', { x: pad.l + i * slot + slot / 2, y: pad.t + plotH + 16,
                                   'text-anchor': 'middle', 'font-size': 10, fill: 'var(--axis-ink)' },
      s.day.slice(5)));
  });
  host.insertBefore(svg, tip);
}

document.querySelectorAll('#range-seg button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#range-seg button').forEach((o) =>
      o.setAttribute('aria-pressed', String(o === b)));
    STATE.days = Number(b.dataset.days);
    load();
  });
});

// Nothing loads until the API key has been accepted (gate.js).
(window.authReady || Promise.resolve()).then(boot);
