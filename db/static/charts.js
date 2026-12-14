/* Chart helpers shared by /analysis and /watchlist.
 *
 * Lifted verbatim from analysis.js so the two pages render identically -- same
 * geometry, same grid, same hover behaviour, same tokens. analysis.js keeps its
 * own copies rather than being rewired, so adding the watchlist charts could not
 * regress a page that already worked.
 */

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

/* Calibration: one bar per ten-point bracket of the Clinical Risk Score, split
 * into the share that succeeded and the share that failed.
 *
 * The success/failure pair sits at ΔE 6.2 under deuteranopia -- inside the floor
 * band where colour alone is not enough -- so the share is printed on each
 * segment and the counts sit under the axis. That is the secondary encoding, and
 * it is also what makes the chart readable without hovering.
 */
function drawCalibration(host, bins) {
  host.querySelectorAll('svg').forEach((n) => n.remove());
  const tip = tooltipFor(host);
  const W = 720, H = 330;
  const pad = { t: 16, r: 16, b: 62, l: 46 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const svg = make('svg', { viewBox: `0 0 ${W} ${H}` });
  svg.style.width = '100%';
  svg.style.height = 'auto';

  const step = plotW / bins.length;
  const bw = Math.min(54, step - 12);
  const Y = (v) => pad.t + plotH - (v / 100) * plotH;

  for (const v of [0, 25, 50, 75, 100]) {
    svg.appendChild(make('line', { x1: pad.l, x2: pad.l + plotW, y1: Y(v), y2: Y(v),
                                   stroke: 'var(--grid)', 'stroke-width': 1 }));
    svg.appendChild(make('text', { x: pad.l - 8, y: Y(v) + 4, 'text-anchor': 'end',
                                   'font-size': 10, fill: 'var(--axis-ink)' }, v + '%'));
  }

  bins.forEach((b, i) => {
    const cx = pad.l + i * step + step / 2;
    const x = cx - bw / 2;
    if (b.n) {
      // Failure sits on the baseline so its share is read from a fixed edge in
      // every bracket; success stacks above it with a 2px surface gap between.
      const fh = (b.pct_failure / 100) * plotH;
      const sh = (b.pct_success / 100) * plotH;
      const segs = [
        { y: pad.t + plotH - fh, h: fh, c: 'var(--outcome-failure)', pct: b.pct_failure, lab: 'failed' },
        { y: pad.t + plotH - fh - sh + 2, h: Math.max(0, sh - 2), c: 'var(--outcome-success)', pct: b.pct_success, lab: 'approved' },
      ];
      for (const s of segs) {
        if (s.h <= 0) continue;
        svg.appendChild(make('rect', { x, y: s.y, width: bw, height: s.h,
                                       fill: s.c, rx: 4 }));
        if (s.h > 17) {
          svg.appendChild(make('text', { x: cx, y: s.y + s.h / 2 + 4, 'text-anchor': 'middle',
                                         'font-size': 11, fill: '#fff',
                                         'font-weight': 600 }, Math.round(s.pct) + '%'));
        }
      }
      const hit = make('rect', { x, y: pad.t, width: bw, height: plotH, fill: 'transparent' });
      hit.addEventListener('mousemove', () => showTip(tip, host, cx * (host.clientWidth / W),
        Y(100) * (host.clientWidth / W),
        `<b>Clinical Risk Score ${b.label}</b><br>${b.n} trials<br>` +
        `${b.success} approved (${b.pct_success}%)<br>${b.failure} failed (${b.pct_failure}%)`));
      hit.addEventListener('mouseleave', () => tip.classList.remove('on'));
      svg.appendChild(hit);
    } else {
      svg.appendChild(make('text', { x: cx, y: pad.t + plotH - 6, 'text-anchor': 'middle',
                                     'font-size': 10, fill: 'var(--text-muted)' }, 'none'));
    }
    svg.appendChild(make('text', { x: cx, y: pad.t + plotH + 16, 'text-anchor': 'middle',
                                   'font-size': 10, fill: 'var(--axis-ink)' }, b.label));
    svg.appendChild(make('text', { x: cx, y: pad.t + plotH + 30, 'text-anchor': 'middle',
                                   'font-size': 10, fill: 'var(--text-muted)' }, 'n=' + b.n));
  });

  svg.appendChild(make('text', { x: pad.l + plotW / 2, y: H - 8, 'text-anchor': 'middle',
                                 'font-size': 11, fill: 'var(--axis-ink)' },
    'Clinical Risk Score band (lower is better)'));
  svg.appendChild(make('text', { x: 12, y: pad.t + plotH / 2, 'text-anchor': 'middle',
                                 'font-size': 11, fill: 'var(--axis-ink)',
                                 transform: `rotate(-90 12 ${pad.t + plotH / 2})` },
    'share of band'));
  host.insertBefore(svg, tip);
}

/* Violin + points: the distribution of Clinical Risk Score for approved and for
 * failed trials, with every trial drawn as a clickable dot.
 *
 * The violin shows the shape; the dots are the point of it. An outlier -- a high
 * risk score that was nevertheless approved -- is exactly the case worth opening,
 * so each dot carries its trial id and calls back on click.
 *
 * The two groups sit in their own labelled columns on one shared axis, so identity
 * never rests on colour alone (the success/failure pair is ΔE 6.2 under deuteranopia).
 */
function kde(values, grid, bw) {
  const n = values.length;
  return grid.map((g) => {
    let s = 0;
    for (const v of values) {
      const z = (g - v) / bw;
      s += Math.exp(-0.5 * z * z);
    }
    return s / (n * bw * Math.sqrt(2 * Math.PI));
  });
}

function drawViolin(host, groups, opt) {
  host.querySelectorAll('svg').forEach((n) => n.remove());
  const tip = tooltipFor(host);
  const W = 720, H = 420;
  const pad = { t: 16, r: 16, b: 54, l: 52 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const svg = make('svg', { viewBox: `0 0 ${W} ${H}` });
  svg.style.width = '100%';
  svg.style.height = 'auto';

  const Y = (v) => pad.t + plotH - (v / 100) * plotH;
  for (const v of [0, 20, 40, 60, 80, 100]) {
    svg.appendChild(make('line', { x1: pad.l, x2: pad.l + plotW, y1: Y(v), y2: Y(v),
                                   stroke: 'var(--grid)', 'stroke-width': 1 }));
    svg.appendChild(make('text', { x: pad.l - 8, y: Y(v) + 4, 'text-anchor': 'end',
                                   'font-size': 10, fill: 'var(--axis-ink)' }, v));
  }

  const colW = plotW / groups.length;
  const grid = [];
  for (let v = 0; v <= 100; v += 2) grid.push(v);

  groups.forEach((g, gi) => {
    const cx = pad.l + gi * colW + colW / 2;
    const vals = g.points.map((p) => p.cdr);
    if (vals.length > 1) {
      // Silverman's rule, floored so a tight cluster still renders as a shape
      // rather than a spike.
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length) || 1;
      const bw = Math.max(4, 1.06 * sd * Math.pow(vals.length, -0.2));
      const dens = kde(vals, grid, bw);
      const peak = Math.max(...dens) || 1;
      const halfW = Math.min(colW * 0.34, 90);
      const right = grid.map((v, i) => `${cx + (dens[i] / peak) * halfW},${Y(v)}`);
      const left = grid.map((v, i) => `${cx - (dens[i] / peak) * halfW},${Y(v)}`).reverse();
      svg.appendChild(make('polygon', {
        points: right.concat(left).join(' '), fill: g.color, 'fill-opacity': 0.18,
        stroke: g.color, 'stroke-width': 1.5, 'stroke-linejoin': 'round' }));
      // Median rule: the one summary worth reading off a violin directly.
      const sorted = vals.slice().sort((a, b) => a - b);
      const med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2]
        : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      svg.appendChild(make('line', { x1: cx - halfW * 0.6, x2: cx + halfW * 0.6,
                                     y1: Y(med), y2: Y(med), stroke: g.color,
                                     'stroke-width': 2.5, 'stroke-linecap': 'round' }));
      svg.appendChild(make('text', { x: cx + halfW * 0.6 + 6, y: Y(med) + 4, 'font-size': 10,
                                     fill: 'var(--axis-ink)' }, 'median ' + med.toFixed(0)));
    }

    // Deterministic jitter: a hash of the trial id, so a dot keeps its place
    // across redraws and the chart does not reshuffle when the toggle flips.
    g.points.forEach((p) => {
      const h = Math.sin(p.id * 12.9898) * 43758.5453;
      const jitter = ((h - Math.floor(h)) - 0.5) * Math.min(colW * 0.42, 110);
      const x = cx + jitter, y = Y(p.cdr);
      const dot = make('circle', { cx: x, cy: y, r: 4, fill: g.color,
                                   stroke: 'var(--chart-surface)', 'stroke-width': 1.5 });
      dot.style.cursor = 'pointer';
      // A hit target larger than the mark, per the interaction rules.
      const hit = make('circle', { cx: x, cy: y, r: 10, fill: 'transparent' });
      hit.style.cursor = 'pointer';
      const show = () => {
        dot.setAttribute('r', 6);
        showTip(tip, host, x * (host.clientWidth / W), y * (host.clientWidth / W),
          `<b>${p.name}</b><br>Clinical Risk Score ${p.cdr.toFixed(0)}<br>` +
          `${g.label}${p.catalyst_date ? ' · ' + p.catalyst_date : ''}` +
          (p.loose ? '<br><i>scored on the molecule alone</i>' : '') +
          '<br><i>click to open</i>');
      };
      const hide = () => { dot.setAttribute('r', 4); tip.classList.remove('on'); };
      hit.addEventListener('mouseenter', show);
      hit.addEventListener('mouseleave', hide);
      hit.addEventListener('click', () => opt.onPick && opt.onPick(p));
      svg.appendChild(dot);
      svg.appendChild(hit);
    });

    svg.appendChild(make('text', { x: cx, y: pad.t + plotH + 20, 'text-anchor': 'middle',
                                   'font-size': 12, fill: 'var(--axis-ink)',
                                   'font-weight': 600 }, g.label));
    svg.appendChild(make('text', { x: cx, y: pad.t + plotH + 35, 'text-anchor': 'middle',
                                   'font-size': 10, fill: 'var(--text-muted)' },
      g.points.length + ' trials'));
  });

  svg.appendChild(make('text', { x: 12, y: pad.t + plotH / 2, 'text-anchor': 'middle',
                                 'font-size': 11, fill: 'var(--axis-ink)',
                                 transform: `rotate(-90 12 ${pad.t + plotH / 2})` },
    'Clinical Risk Score (lower is better)'));
  host.insertBefore(svg, tip);
}
