/* Key Location Plan engine – builds an A3 sheet (mm, y down) as drawing ops,
   renders ops to SVG (preview) and to jsPDF (vector PDF). */
(function (G) {
'use strict';
const BLUE = '#1f3fbf', RED = '#d40000', GREEN = '#0a7a3a', INK = '#1f3fbf';
const PT = 0.3528; // mm per pt

/* ---------------- ops ---------------- */
function Ops() { this.ops = []; }
Ops.prototype = {
  L(x1, y1, x2, y2, o = {}) { this.ops.push({ t: 'l', x1, y1, x2, y2, c: o.c || BLUE, w: o.w || 0.25, dash: o.dash }); },
  P(pts, o = {}) { if (pts.length > 1) this.ops.push({ t: 'p', pts, c: o.c === undefined ? BLUE : o.c, w: o.w || 0.25, fill: o.fill, close: !!o.close, dash: o.dash }); },
  R(x1, y1, x2, y2, o = {}) { this.P([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], Object.assign({ close: true }, o)); },
  C(x, y, r, o = {}) { this.ops.push({ t: 'c', x, y, r, c: o.c === undefined ? BLUE : o.c, w: o.w || 0.25, fill: o.fill }); },
  T(s, x, y, o = {}) { if (s === '' || s == null) return; this.ops.push({ t: 't', s: String(s), x, y, pt: o.pt || 8, c: o.c || INK, b: !!o.b, al: o.al || 'c', rot: o.rot || 0 }); },
  I(url, x, y, w, h, fmt) { this.ops.push({ t: 'i', url, x, y, w, h, fmt }); }
};
const tw = (s, pt) => String(s).length * pt * PT * 0.58;   // rough Times width
function wrap(s, maxW, pt) {
  const words = String(s || '').toUpperCase().split(/\s+/).filter(Boolean), out = [];
  let cur = '';
  words.forEach(w => { const t = cur ? cur + ' ' + w : w; if (tw(t, pt) > maxW && cur) { out.push(cur); cur = w; } else cur = t; });
  if (cur) out.push(cur);
  return out;
}
function textBlock(o, s, x, y, maxW, pt, opt = {}) {
  let lines = wrap(s, maxW, pt);
  while (lines.length > (opt.maxLines || 3) && pt > 5) { pt -= 0.5; lines = wrap(s, maxW, pt); }
  const lh = pt * PT * 1.25;
  lines.forEach((l, i) => o.T(l, x, y + (i - (lines.length - 1) / 2) * lh, Object.assign({ pt }, opt)));
}
/* 45° hatch clipped to a convex polygon */
function hatch(o, poly, gap, c) {
  const ds = poly.map(p => p[0] - p[1]), d0 = Math.min(...ds), d1 = Math.max(...ds);
  for (let d = d0 + gap / 2; d < d1; d += gap) {
    const hits = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], fa = a[0] - a[1] - d, fb = b[0] - b[1] - d;
      if ((fa <= 0 && fb > 0) || (fa > 0 && fb <= 0)) { const t = fa / (fa - fb); hits.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    if (hits.length >= 2) o.L(hits[0][0], hits[0][1], hits[1][0], hits[1][1], { c, w: 0.18 });
  }
}
function offsetLine(pts, d) {
  const n = pts.length, out = [];
  const nor = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [-dy / l, dx / l]; };
  for (let i = 0; i < n; i++) {
    let m;
    if (i === 0) m = nor(pts[0], pts[1]);
    else if (i === n - 1) m = nor(pts[n - 2], pts[n - 1]);
    else {
      const n1 = nor(pts[i - 1], pts[i]), n2 = nor(pts[i], pts[i + 1]);
      let mx = n1[0] + n2[0], my = n1[1] + n2[1]; const l = Math.hypot(mx, my) || 1; mx /= l; my /= l;
      const k = Math.min(3, 1 / Math.max(0.33, mx * n1[0] + my * n1[1])); m = [mx * k, my * k];
    }
    out.push([pts[i][0] + m[0] * d, pts[i][1] + m[1] * d]);
  }
  return out;
}
const readable = a => { a = ((a % 360) + 360) % 360; if (a > 90 && a <= 270) a -= 180; return a > 180 ? a - 360 : a; };
function arrow(o, x, y, ang, c, s = 3) { // ang: screen radians (y down)
  const cs = Math.cos(ang), sn = Math.sin(ang);
  o.P([[x + cs * s, y + sn * s], [x - sn * s * 0.45, y + cs * s * 0.45], [x + sn * s * 0.45, y - cs * s * 0.45]], { c, fill: c, close: true, w: 0.1 });
}
function northArrow(o, x, y, s = 9) {
  o.L(x, y + s, x, y - s, { w: 0.35 });
  o.P([[x, y - s], [x - s * 0.32, y - s * 0.2], [x, y - s * 0.42]], { fill: BLUE, close: true, w: 0.1 });
  o.P([[x, y - s], [x + s * 0.32, y - s * 0.2], [x, y - s * 0.42]], { close: true, w: 0.25 });
  o.T('N', x, y - s - 3.5, { pt: 11, b: true });
}

/* ---------------- geometry helpers ---------------- */
const RAD = Math.PI / 180;
function decode(enc) {
  const pts = []; let i = 0, lat = 0, lng = 0;
  while (i < enc.length) {
    let b, sh = 0, r = 0; do { b = enc.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); lat += (r & 1) ? ~(r >> 1) : r >> 1;
    sh = 0; r = 0; do { b = enc.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); lng += (r & 1) ? ~(r >> 1) : r >> 1;
    pts.push([lat / 1e5, lng / 1e5]);
  }
  return pts;
}
function hav(a, b) {
  const R = 6371000, dLa = (b[0] - a[0]) * RAD, dLo = (b[1] - a[1]) * RAD;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Array(pts.length).fill(false); keep[0] = keep[pts.length - 1] = true;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let md = 0, mi = -1;
    const [x1, y1] = pts[a], [x2, y2] = pts[b], L = Math.hypot(x2 - x1, y2 - y1) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((x2 - x1) * (y1 - pts[i][1]) - (x1 - pts[i][0]) * (y2 - y1)) / L; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = true; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const fmtFt = f => { const ft = Math.floor(f + 1e-6), inch = Math.round((f - ft) * 12); return inch === 12 ? `${ft + 1}'-0"` : `${ft}'-${inch}"`; };

/* ---------------- sheet ---------------- */
const W = 420, H = 297, TX = 326;
function build(M) {
  const o = new Ops();
  // frame
  o.R(4, 4, W - 4, H - 4, { w: 0.25 }); o.R(7, 7, W - 7, H - 7, { w: 0.6 });
  o.L(TX, 7, TX, H - 7, { w: 0.6 });
  siteDetail(o, M, 10, 10, 166, 150);
  locationMap(o, M, 170, 10, 322, 212);
  satellite(o, M, 10, 154, 166, 290);
  coords(o, M, 172, 214, 322, 290);
  titleBlock(o, M);
  return o;
}

function siteDetail(o, M, x0, y0, x1, y1) {
  o.T('SITE SURROUNDING DETAIL', (x0 + x1) / 2, y0 + 5, { pt: 11, b: true });
  o.L((x0 + x1) / 2 - 31, y0 + 8.2, (x0 + x1) / 2 + 31, y0 + 8.2, { w: 0.3 });
  const F = Math.max(+M.front || 20, 5), D = Math.max(+M.depth || 40, 5);
  const Wr = Math.min(Math.max(+M.roadW || 20, 0.45 * F, 0.22 * D), 1.25 * F);
  const R = M.roadSide || 'S';
  const AX = { S: [[1, 0], [0, 1]], N: [[-1, 0], [0, -1]], W: [[0, -1], [1, 0]], E: [[0, 1], [-1, 0]] }[R];
  const DIRS = { S: ['W', 'E', 'N'], N: ['E', 'W', 'S'], W: ['N', 'S', 'E'], E: ['S', 'N', 'W'] }[R];
  const [Ld, Rd, Bd] = DIRS;
  const b = M.bounds || {};
  const boxes = [
    { u0: -F / 2, u1: F / 2, v0: 0, v1: D, prop: true },
    { u0: -3 * F / 2, u1: -F / 2, v0: 0, v1: D, s: b[Ld] || 'OPEN PLOT' },
    { u0: F / 2, u1: 3 * F / 2, v0: 0, v1: D, s: b[Rd] || 'OPEN PLOT' },
    { u0: -5 * F / 2, u1: -3 * F / 2, v0: 0, v1: D, s: M['bey' + Ld] || 'OPEN PLOT' },
    { u0: 3 * F / 2, u1: 5 * F / 2, v0: 0, v1: D, s: M['bey' + Rd] || 'OPEN PLOT' },
    { u0: -F / 2, u1: F / 2, v0: D, v1: 2 * D, s: b[Bd] || 'OPEN PLOT' },
    { u0: -3 * F / 2, u1: -F / 2, v0: -Wr - 0.8 * D, v1: -Wr, s: M.acrossL || 'OPEN PLOT' },
    { u0: -F / 2, u1: F / 2, v0: -Wr - 0.8 * D, v1: -Wr, s: M.acrossC || 'OPEN PLOT' },
    { u0: F / 2, u1: 3 * F / 2, v0: -Wr - 0.8 * D, v1: -Wr, s: M.acrossR || 'OPEN PLOT' }
  ];
  const roadU = [-5 * F / 2 - 0.35 * F, 5 * F / 2 + 0.35 * F];
  const wpt = (u, v) => [u * AX[0][0] + v * AX[1][0], u * AX[0][1] + v * AX[1][1]];
  const all = []; boxes.forEach(q => { all.push(wpt(q.u0, q.v0), wpt(q.u1, q.v1)); }); all.push(wpt(roadU[0], -Wr), wpt(roadU[1], 0));
  const mnx = Math.min(...all.map(p => p[0])), mxx = Math.max(...all.map(p => p[0])), mny = Math.min(...all.map(p => p[1])), mxy = Math.max(...all.map(p => p[1]));
  const ax0 = x0 + 4, ax1 = x1 - 4, ay0 = y0 + 13, ay1 = y1 - 4;
  const s = Math.min((ax1 - ax0) / (mxx - mnx), (ay1 - ay0) / (mxy - mny));
  const ox = (ax0 + ax1) / 2 - (mnx + mxx) / 2 * s, oy = (ay0 + ay1) / 2 + (mny + mxy) / 2 * s;
  const sc = (u, v) => { const w = wpt(u, v); return [ox + w[0] * s, oy - w[1] * s]; };
  const rect = q => [sc(q.u0, q.v0), sc(q.u1, q.v0), sc(q.u1, q.v1), sc(q.u0, q.v1)];
  // road (double line, open ends)
  const e1 = [sc(roadU[0], 0), sc(roadU[1], 0)], e2 = [sc(roadU[0], -Wr), sc(roadU[1], -Wr)];
  o.L(e1[0][0], e1[0][1], e1[1][0], e1[1][1], { w: 0.35 }); o.L(e2[0][0], e2[0][1], e2[1][0], e2[1][1], { w: 0.35 });
  const uAng = Math.atan2(-AX[0][1], AX[0][0]) / RAD; // screen angle of +u (deg, y-up ccw)
  const rc = sc(0, -Wr / 2), rot = readable(uAng);
  o.T(`${+M.roadW || ''}${+M.roadW ? ' FT WIDE ' : ''}${(M.roadName || 'ROAD').toUpperCase()}`, rc[0], rc[1], { pt: 7.5, rot, b: true });
  const ea = sc(roadU[1] - 0.12 * F, -Wr / 2), eb = sc(roadU[0] + 0.12 * F, -Wr / 2);
  arrow(o, ea[0], ea[1], Math.atan2(-AX[0][1], AX[0][0]), BLUE, 2.6);
  arrow(o, eb[0], eb[1], Math.atan2(AX[0][1], -AX[0][0]), BLUE, 2.6);
  // boxes
  boxes.forEach(q => {
    const r = rect(q), xs = r.map(p => p[0]), ys = r.map(p => p[1]);
    const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys), cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    if (q.prop) {
      hatch(o, r, 2.2, RED); o.P(r, { c: RED, w: 0.7, close: true });
      const pw = Math.min(bw - 3, 30), ph = Math.min(bh - 4, 10);
      o.R(cx - pw / 2, cy - ph / 2, cx + pw / 2, cy + ph / 2, { c: RED, fill: '#ffffff', w: 0.2 });
      o.T('PLOT NO. ' + (M.plotNo || '–'), cx, cy - ph * 0.18, { pt: Math.max(5.5, Math.min(8, pw * 0.3)), c: RED, b: true });
      o.T(`(${M.area || '–'} SQ.FT.)`, cx, cy + ph * 0.26, { pt: 6.2, c: RED });
      // dimensions: front along road edge (v=0) and depth along left edge
      const fl = Math.hypot(...[0, 1].map(k => sc(F / 2, 0)[k] - sc(-F / 2, 0)[k]));
      const fpos = sc(0, D * 0.09);
      if (fl > 14) o.T(`${fmtFt(F)} (${(F * 0.3048).toFixed(2)} M)`, fpos[0], fpos[1], { pt: 5.6, c: RED, b: true, rot });
      const vAng = readable(Math.atan2(AX[1][1], AX[1][0]) / RAD), dpos = sc(-F / 2 + F * 0.11, D / 2);
      o.T(`${fmtFt(D)} (${(D * 0.3048).toFixed(2)} M)`, dpos[0], dpos[1], { pt: 5.6, c: RED, b: true, rot: vAng });
    } else {
      o.P(r, { close: true, w: 0.3 });
      textBlock(o, q.s, cx, cy, bw - 2.5, Math.max(5.5, Math.min(7.5, bw * 0.3)), { maxLines: 4 });
    }
  });
  northArrow(o, x1 - 7, y0 + 22, 7);
}

function locationMap(o, M, x0, y0, x1, y1) {
  o.T('LOCATION MAP', (x0 + x1) / 2, y0 + 5, { pt: 11, b: true });
  o.L((x0 + x1) / 2 - 17, y0 + 8.2, (x0 + x1) / 2 + 17, y0 + 8.2, { w: 0.3 });
  const P0 = [+M.lat, +M.lng], LM = M.lm && isFinite(+M.lm.lat) && +M.lm.lat ? [+M.lm.lat, +M.lm.lng] : null;
  const rt = M.route && M.route.pts && M.route.pts.length > 1 ? M.route : null;
  const ky = 111320, kx = 111320 * Math.cos(P0[0] * RAD);
  const loc = p => [(p[1] - P0[1]) * kx, (p[0] - P0[0]) * ky];
  const steps = rt ? rt.steps || [] : [];
  const boxH = 6 + Math.max(2, steps.length + (rt && rt.gap > 12 ? 1 : 0)) * 4.2;
  const ax0 = x0 + 6, ax1 = x1 - 6, ay0 = y0 + 14, ay1 = y1 - boxH - 6;
  let path = rt ? rt.pts.map(loc) : [];
  const gapOn = rt && rt.gap > 12;
  if (gapOn) path.push([0, 0]);
  const pts = path.concat([[0, 0]], LM ? [loc(LM)] : []);
  if (!pts.length) return;
  const mnx = Math.min(...pts.map(p => p[0])), mxx = Math.max(...pts.map(p => p[0])), mny = Math.min(...pts.map(p => p[1])), mxy = Math.max(...pts.map(p => p[1]));
  const spanX = Math.max(mxx - mnx, 60), spanY = Math.max(mxy - mny, 60);
  const s = Math.min((ax1 - ax0) / (spanX * 1.3), (ay1 - ay0) / (spanY * 1.3));
  const ox = (ax0 + ax1) / 2 - (mnx + mxx) / 2 * s, oy = (ay0 + ay1) / 2 + (mny + mxy) / 2 * s;
  const sc = p => [ox + p[0] * s, oy - p[1] * s];
  let sp = simplify(path.map(sc), 1.1);
  const PP = sc([0, 0]);
  if (sp.length > 1) {
    // extend the road a little before the start so it reads as a through road
    const a = sp[0], b = sp[1], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const ext = [a[0] - (b[0] - a[0]) / l * 9, a[1] - (b[1] - a[1]) / l * 9];
    const road = [ext].concat(sp);
    [-1.9, 1.9].forEach(d => o.P(offsetLine(road, d), { w: 0.32 }));
    o.P(sp, { c: RED, w: 0.55, dash: [2.2, 1.2] });
    // arrows on longest segments of each step
    for (let i = 1; i < sp.length; i++) {
      const p = sp[i - 1], q = sp[i], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (L > 14) arrow(o, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2, Math.atan2(q[1] - p[1], q[0] - p[0]), RED, 2.8);
    }
    // turn markers from steps
    steps.forEach((st, i) => {
      if (!i || !st.start) return;
      const t = sc(loc(st.start));
      o.C(t[0], t[1], 1.6, { c: RED, w: 0.35 });
      o.T('T' + i, t[0] + 3.2, t[1] - 2.6, { pt: 7, c: RED, b: true, al: 'l' });
    });
    if (gapOn) {
      const g = sc(loc(rt.end)); o.C(g[0], g[1], 1.2, { c: RED, w: 0.3 });
    }
  } else if (LM) {
    const L2 = sc(loc(LM)); o.L(L2[0], L2[1], PP[0], PP[1], { c: RED, w: 0.5, dash: [2, 1.2] });
  }
  // landmark flag
  if (LM) {
    const L2 = sc(loc(LM));
    o.L(L2[0], L2[1], L2[0], L2[1] - 8, { w: 0.3 }); o.R(L2[0], L2[1] - 8, L2[0] + 4.5, L2[1] - 5.5, { w: 0.3 });
    const right = L2[0] < (x0 + x1) / 2 + 20;
    o.T((M.lm.name || 'LANDMARK').toUpperCase(), L2[0] + (right ? 6 : -2), L2[1] - 6.8, { pt: 7.5, b: true, al: right ? 'l' : 'r' });
    o.T('NEARBY LANDMARK', L2[0] + (right ? 6 : -2), L2[1] - 3.3, { pt: 5.8, al: right ? 'l' : 'r' });
  }
  // property marker
  o.R(PP[0] - 1.8, PP[1] - 1.8, PP[0] + 1.8, PP[1] + 1.8, { c: RED, fill: RED, w: 0.1 });
  o.C(PP[0], PP[1], 6, { c: RED, w: 0.35 });
  const lr = PP[0] > (x0 + x1) / 2;
  o.T('SUBJECT PROPERTY', PP[0] + (lr ? -8 : 8), PP[1] - 7, { pt: 8.5, c: RED, b: true, al: lr ? 'r' : 'l' });
  o.T('PLOT NO. ' + (M.plotNo || '–'), PP[0] + (lr ? -8 : 8), PP[1] - 3.6, { pt: 6.5, c: RED, al: lr ? 'r' : 'l' });
  northArrow(o, x1 - 8, y0 + 24, 7);
  // route box
  const by0 = y1 - boxH, bx0 = x0 + 4, bx1 = x1 - 4;
  o.R(bx0, by0, bx1, y1 - 1, { w: 0.3 });
  const aer = LM ? Math.round(hav(LM, P0) / 10) * 10 : 0;
  const byRoad = rt ? Math.round((rt.dist + (gapOn ? rt.gap : 0)) / 10) * 10 : 0;
  o.T(rt ? `LANDMARK TO PROPERTY: APPROX. ${byRoad >= 1000 ? (byRoad / 1000).toFixed(2) + ' KM' : byRoad + ' M'} BY ROAD` + (aer ? `  |  AERIAL ${aer >= 1000 ? (aer / 1000).toFixed(2) + ' KM' : aer + ' M'}` : '')
    : (aer ? `LANDMARK TO PROPERTY: AERIAL APPROX. ${aer} M (ROUTE NOT AVAILABLE)` : 'ROUTE NOT AVAILABLE'), (bx0 + bx1) / 2, by0 + 3.6, { pt: 7.2, b: true });
  let yy = by0 + 7.8;
  steps.forEach((st, i) => {
    const d = st.dist >= 1000 ? (st.dist / 1000).toFixed(2) + ' KM' : Math.round(st.dist / 10) * 10 + ' M';
    o.T(`${i ? 'T' + i : 'START'}: ${String(st.text || '').toUpperCase().slice(0, 62)} – ${d}`, bx0 + 3, yy, { pt: 6.3, al: 'l', c: i ? INK : INK });
    yy += 4.2;
  });
  if (gapOn) o.T(`LAST ~${Math.round(rt.gap / 10) * 10} M ON ${(M.roadName || 'COLONY ROAD').toUpperCase()} UP TO THE PLOT (NOT ON GOOGLE MAP)`, bx0 + 3, yy, { pt: 6.3, al: 'l' });
}

function satellite(o, M, x0, y0, x1, y1) {
  o.T('GOOGLE MAP VIEW (SATELLITE WITH ROUTE)', (x0 + x1) / 2, y0 + 3, { pt: 9, b: true });
  const bx0 = x0 + 2, by0 = y0 + 6, bx1 = x1 - 2, by1 = y1 - 5;
  if (M.sat && M.sat.url) {
    const ar = M.sat.w / M.sat.h, bw = bx1 - bx0, bh = by1 - by0;
    let w = bw, h = bw / ar; if (h > bh) { h = bh; w = bh * ar; }
    const ix = (bx0 + bx1) / 2 - w / 2, iy = by0;
    o.I(M.sat.url, ix, iy, w, h, M.sat.fmt || 'JPEG');
    o.R(ix, iy, ix + w, iy + h, { w: 0.5 });
    o.T(M.sat.src === 'google' ? 'P = SUBJECT PROPERTY   ·   L = LANDMARK   ·   Imagery / Map data ©Google' : 'SITE MAP VIEW (UPLOADED)', (x0 + x1) / 2, iy + h + 2.8, { pt: 6 });
  } else {
    o.R(bx0, by0, bx1, by1, { w: 0.3, dash: [1.5, 1.2] });
    o.T('SATELLITE VIEW NOT ADDED', (bx0 + bx1) / 2, (by0 + by1) / 2, { pt: 8 });
  }
}

function coords(o, M, x0, y0) {
  const lat = (+M.lat || 0).toFixed(6), lng = (+M.lng || 0).toFixed(6);
  o.T('GOOGLE', x0 + 4, y0 + 14, { pt: 26, b: true, al: 'l' });
  o.T('CO-ORDINATES', x0 + 4, y0 + 30, { pt: 26, b: true, al: 'l' });
  o.T(`:- ${lat}, ${lng}`, x0 + 4, y0 + 46, { pt: 23, b: true, al: 'l' });
  o.T(`(LAT ${lat} N  |  LONG ${lng} E)`, x0 + 4, y0 + 56, { pt: 8, al: 'l' });
}

function titleBlock(o, M) {
  const x0 = TX, x1 = W - 7, cx = (x0 + x1) / 2; let y = 7;
  const hr = yy => o.L(x0, yy, x1, yy, { w: 0.5 });
  o.T('UNIQUE ENGINEERING & ASSOCIATES', cx, y + 6, { pt: 9.6, b: true });
  o.T('Office 301, Sahara Homes, Shivaji Nagar, Bhopal (M.P.)', cx, y + 11, { pt: 6.2 });
  y += 14; hr(y);
  // compass
  const ccy = y + 25, r = 14;
  o.C(cx, ccy, r, { w: 0.3 }); o.C(cx, ccy, r * 0.55, { w: 0.25 });
  o.L(cx - r - 3, ccy, cx + r + 3, ccy, { w: 0.25 }); o.L(cx, ccy - r - 3, cx, ccy + r + 3, { w: 0.25 });
  o.P([[cx, ccy - r - 1], [cx - 3.3, ccy - 2.5], [cx + 3.3, ccy - 2.5]], { fill: BLUE, close: true, w: 0.1 });
  o.T('N', cx, ccy - r - 5.5, { pt: 12, b: true }); o.T('S', cx, ccy + r + 5.5, { pt: 10.5, b: true });
  o.T('E', cx + r + 6, ccy, { pt: 10.5, b: true }); o.T('W', cx - r - 6, ccy, { pt: 10.5, b: true });
  y += 52; hr(y);
  ['THIS DRAWING IS PREPARED ON THE BASIS OF SITE VISIT,', 'DOCUMENTS AND INFORMATION PROVIDED BY THE APPLICANT,',
    'FOR VALUATION PURPOSE ONLY. IT DOES NOT CERTIFY', 'OWNERSHIP OR TITLE OF THE PROPERTY. ROUTE AS PER', 'GOOGLE MAPS; LOCATION MAP IS NOT TO SCALE.']
    .forEach((l, i) => o.T(l, x0 + 2.5, y + 4 + i * 3.4, { pt: 5.6, al: 'l' }));
  y += 21; hr(y);
  o.T('PROPERTY AREA DETAIL', x0 + 2.5, y + 4, { pt: 8.5, b: true, al: 'l' }); y += 7.5; hr(y);
  const F = +M.front || 0, D = +M.depth || 0, A = +M.area || 0;
  o.T('PLOT SIZE', x0 + 3, y + 4.5, { pt: 7.5, al: 'l' }); o.T(F && D ? `${fmtFt(F)} X ${fmtFt(D)}` : '–', x1 - 3, y + 4.5, { pt: 7.5, b: true, al: 'r' });
  o.T('TOTAL PLOT AREA', x0 + 3, y + 9.5, { pt: 7.5, al: 'l' }); o.T(A ? `${A} SQ.FT. (${(A * 0.09290304).toFixed(2)} SQ.M)` : '–', x1 - 3, y + 9.5, { pt: 7.5, b: true, al: 'r' });
  y += 13; hr(y);
  o.T('PROJECT TITLE', x0 + 2.5, y + 4, { pt: 8.5, b: true, al: 'l' }); y += 7.5; hr(y);
  let yy = y + 4.5;
  const line = (s, pt, b) => { if (s === null) { yy += 1.6; return; } wrap(s, x1 - x0 - 5, pt).forEach(l => { o.T(l, x0 + 2.5, yy, { pt, b, al: 'l' }); yy += pt * PT * 1.35; }); };
  line('KEY LOCATION PLAN - ' + (M.ptype || 'OPEN PLOT (RESIDENTIAL)'), 7.2, true); line(null);
  line('CUSTOMER : ' + (M.customer || ''), 7.6, true); line('PROPERTY CODE : ' + (M.code || ''), 7); line('DATE OF VISIT : ' + (M.visit || ''), 7); line(null);
  line(M.address || '', 5.9); line(null);
  const b = M.bounds || {};
  line('BOUNDARIES (AS PER SITE)', 7, true);
  line(`N : ${b.N || '–'}    S : ${b.S || '–'}`, 6.2); line(`E : ${b.E || '–'}    W : ${b.W || '–'}`, 6.2); line(null);
  if (M.lm && M.lm.name) line('LANDMARK : ' + M.lm.name, 6.2);
  const dd = [M.dRail && 'RLY STN ' + M.dRail, M.dBus && 'BUS STAND ' + M.dBus, M.dHosp && 'HOSPITAL ' + M.dHosp].filter(Boolean).join(' | ');
  if (dd) line(dd.toUpperCase(), 6.2);
  line(null); line('SCALE : NOT TO SCALE      DATE : ' + (M.date || ''), 6.8, true);
  y = Math.max(yy + 1, 248); hr(y);
  o.L(cx, y, cx, H - 7, { w: 0.5 });
  o.T('SIGN. OF ENGINEER', (x0 + cx) / 2, y + 4, { pt: 7, b: true }); o.T('SIGN. OF APPLICANT', (cx + x1) / 2, y + 4, { pt: 7, b: true });
  o.L(x0, y + 7.5, x1, y + 7.5, { w: 0.25 });
}

/* ---------------- renderers ---------------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toSVG(o) {
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="'Times New Roman',Times,serif"><rect width="${W}" height="${H}" fill="#fff"/>`];
  for (const p of o.ops) {
    const da = p.dash ? ` stroke-dasharray="${p.dash.join(' ')}"` : '';
    if (p.t === 'l') parts.push(`<line x1="${p.x1.toFixed(2)}" y1="${p.y1.toFixed(2)}" x2="${p.x2.toFixed(2)}" y2="${p.y2.toFixed(2)}" stroke="${p.c}" stroke-width="${p.w}"${da}/>`);
    else if (p.t === 'p') parts.push(`<${p.close ? 'polygon' : 'polyline'} points="${p.pts.map(q => q[0].toFixed(2) + ',' + q[1].toFixed(2)).join(' ')}" fill="${p.fill || 'none'}" stroke="${p.c || 'none'}" stroke-width="${p.w}" stroke-linejoin="round"${da}/>`);
    else if (p.t === 'c') parts.push(`<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="${p.r}" fill="${p.fill || 'none'}" stroke="${p.c}" stroke-width="${p.w}"/>`);
    else if (p.t === 't') {
      const an = p.al === 'l' ? 'start' : p.al === 'r' ? 'end' : 'middle';
      const tr = p.rot ? ` transform="rotate(${-p.rot} ${p.x.toFixed(2)} ${p.y.toFixed(2)})"` : '';
      parts.push(`<text x="${p.x.toFixed(2)}" y="${p.y.toFixed(2)}" font-size="${(p.pt * PT).toFixed(2)}" fill="${p.c}" text-anchor="${an}" dominant-baseline="central"${p.b ? ' font-weight="700"' : ''}${tr}>${esc(p.s)}</text>`);
    } else if (p.t === 'i') parts.push(`<image href="${p.url}" x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" preserveAspectRatio="none"/>`);
  }
  parts.push('</svg>');
  return parts.join('');
}
function toPDF(o, jsPDF, meta) {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3', compress: true });
  if (meta) pdf.setProperties(meta);
  const col = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  for (const p of o.ops) {
    if (p.t === 'l' || p.t === 'p' || p.t === 'c') {
      pdf.setLineWidth(p.w); if (p.c) pdf.setDrawColor(...col(p.c)); pdf.setLineDashPattern(p.dash || [], 0);
      if (p.fill) pdf.setFillColor(...col(p.fill));
      const style = p.fill && p.c ? 'FD' : p.fill ? 'F' : 'S';
      if (p.t === 'l') pdf.line(p.x1, p.y1, p.x2, p.y2);
      else if (p.t === 'c') pdf.circle(p.x, p.y, p.r, style);
      else {
        const d = []; for (let i = 1; i < p.pts.length; i++) d.push([p.pts[i][0] - p.pts[i - 1][0], p.pts[i][1] - p.pts[i - 1][1]]);
        pdf.lines(d, p.pts[0][0], p.pts[0][1], [1, 1], p.close ? style : 'S', !!p.close);
      }
      pdf.setLineDashPattern([], 0);
    } else if (p.t === 't') {
      pdf.setFont('times', p.b ? 'bold' : 'normal'); pdf.setFontSize(p.pt); pdf.setTextColor(...col(p.c));
      const w = pdf.getTextWidth(p.s), a = (p.rot || 0) * RAD;
      const k = p.al === 'l' ? 0 : p.al === 'r' ? 1 : 0.5;
      const x = p.x - Math.cos(a) * w * k, y = p.y + Math.sin(a) * w * k;
      pdf.text(p.s, x, y, { angle: p.rot || 0, baseline: 'middle' });
    } else if (p.t === 'i') {
      try { pdf.addImage(p.url, p.fmt || 'JPEG', p.x, p.y, p.w, p.h, undefined, 'FAST'); } catch (e) {}
    }
  }
  return pdf;
}

G.KeyplanEngine = { build, toSVG, toPDF, decode, hav, simplify };
})(typeof window !== 'undefined' ? window : globalThis);
