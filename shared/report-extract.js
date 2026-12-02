/* HomeFirst valuation report -> structured data (works on pdf.js text items) */
(function (G) {
'use strict';
const DIRK = { North: 'N', South: 'S', East: 'E', West: 'W' };

function linesOf(items) {
  const rows = [];
  items.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(it => {
    const r = rows.find(r => Math.abs(r.y - it.y) < 2.5);
    if (r) r.items.push(it); else rows.push({ y: it.y, items: [it] });
  });
  return rows.map(r => { r.items.sort((a, b) => a.x - b.x); r.text = r.items.map(i => i.s).join('  '); return r; });
}
const clean = s => s.replace(/\s+/g, ' ').trim();

function extract(pages) {
  const out = { bounds: {}, roads: [], builtup: [], notes: [] };
  const all = [];
  pages.forEach((items, p) => items.forEach(it => all.push({ ...it, p })));
  const pageLines = pages.map(linesOf);
  const fullText = pageLines.map(ls => ls.map(l => l.text).join('\n')).join('\n\n');
  out.fullText = fullText;
  const flat = fullText.replace(/[ \t]+/g, ' ');
  const m = (re, s = flat) => { const r = s.match(re); return r ? clean(r[1]) : ''; };

  out.customer = m(/Customer Name:\s*([^\n]+)/);
  out.code = m(/Property Code:\s*(PROP-?\s*\d+)/).replace(/\s+/g, '');
  out.reportDate = m(/Report Generation Date:\s*([\d\/.-]+)/);
  out.visitDate = m(/Date of Visit\s+([\d\/.-]+)/);
  out.pin = m(/Pin Code\s+(\d{6})/);
  out.roadWidth = +m(/Approach Road Width \(ft\)\s+(\d+(?:\.\d+)?)/) || 0;

  const find = (re, maxX = 90) => all.find(i => re.test(i.s) && i.x < maxX);
  const block = (p, y0, y1, x0 = 90, x1 = 345) =>
    clean(linesOf(all.filter(i => i.p === p && i.y >= y0 && i.y < y1 && i.x >= x0 && i.x < x1)).map(l => l.text).join(' '));

  // owner
  const cur = find(/^Current$/), docs = cur && all.find(i => i.p === cur.p && /^Documents$/.test(i.s) && i.x < 90 && i.y > cur.y);
  if (cur) {
    const raw = block(cur.p, cur.y - 4, docs ? docs.y - 4 : cur.y + 40).replace(/W\s*\/\s*O/g, 'W/O').replace(/S\s*\/\s*O/g, 'S/O').replace(/D\s*\/\s*O/g, 'D/O');
    out.ownerRaw = raw;
    const parts = raw.split(/\)\s*,?\s*AND\s+/i).map(s => s.trim());
    const buyer = parts.find(s => /BUYER/i.test(s)) || parts[parts.length - 1] || raw;
    out.owner = clean(buyer.replace(/\((BUYER|SELLER|SALLER)\)?/ig, '').replace(/^AND\s+/i, ''));
    out.ownerOptions = parts.map(s => clean(s.replace(/\(?(BUYER|SELLER|SALLER)\)?/ig, ''))).filter(Boolean);
  }
  // address
  const ad = find(/^Address of$/);
  if (ad) {
    const nm = all.find(i => i.p === ad.p && /^Name on$/.test(i.s) && i.x < 90 && i.y > ad.y);
    out.address = block(ad.p, ad.y - 14, nm ? nm.y - 3 : ad.y + 30, 90, 200);
  }
  // boundaries (as per site)
  const hs = all.find(i => /^As per site$/.test(i.s)), hp = hs && all.find(i => i.p === hs.p && /^As per plan$/.test(i.s));
  if (hs) {
    const dl = all.filter(i => i.p === hs.p && /^(North|South|East|West)$/.test(i.s) && i.x < 90).sort((a, b) => a.y - b.y);
    dl.forEach((d, k) => {
      const prev = dl[k - 1], next = dl[k + 1];
      const up = prev ? (d.y - prev.y) / 2 - 0.5 : 14, dn = next ? (next.y - d.y) / 2 - 0.5 : 14;
      out.bounds[DIRK[d.s]] = block(hs.p, d.y - up, d.y + dn, hs.x - 6, hp ? hp.x - 6 : hs.x + 100);
    });
  }
  Object.entries(out.bounds).forEach(([d, t]) => {
    if (/ROAD/i.test(t)) { const w = t.match(/(\d+(?:\.\d+)?)\s*(?:FT|FEET|')/i); out.roads.push({ dir: d, width: w ? +w[1] : out.roadWidth, text: t }); }
  });
  out.roads.sort((a, b) => b.width - a.width);
  out.road = out.roads[0] ? out.roads[0].dir : '';
  if (out.roads.length > 1) out.notes.push(`Corner plot: ${out.roads.map(r => r.dir + ' (' + (r.width || '?') + ' ft)').join(', ')} – sabse chaudi road ko front maana.`);

  // areas
  const land = flat.match(/Land\s+As per\s+Area[\s\S]*?\n\s*([\d.]+)\s+([\d.]+)\s+([\d,]+)/);
  const obsA = flat.match(/Land Area Is\s*(?:[\d.]+\s*[xX×*]\s*[\d.]+\s*=\s*)?([\d.]+)\s*Sq\.?\s*ft/i);
  const addrA = (out.address || '').match(/Area\s*([\d.]+)\s*Sq/i);
  out.docArea = +(obsA && obsA[1]) || +(land && land[1]) || +(addrA && addrA[1]) || 0;

  // observations + dimensions
  const ob = fullText.match(/Observations Details\s*([\s\S]*?)(?:\n\s*13\.|Billing Details|$)/);
  out.observations = ob ? clean(ob[1]) : '';
  const dimSrc = [out.observations, out.address].join(' ');
  const DIM = /(\d+(?:\.\d+)?)\s*(?:(?:'|’|ft\.?|feet)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|”|in)?)?)?\s*(m|mtr|meter|metre)?\.?\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*(?:(?:'|’|ft\.?|feet)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|”|in)?)?)?\s*(m|mtr|meter|metre)?/gi;
  const found = [];
  let mm;
  while ((mm = DIM.exec(dimSrc))) {
    let a = +mm[1] + (mm[2] ? +mm[2] / 12 : 0), b = +mm[4] + (mm[5] ? +mm[5] / 12 : 0);
    if (mm[3] || mm[6]) { a *= 3.28084; b *= 3.28084; }
    if (a >= 5 && b >= 5 && a < 500 && b < 500) found.push({ a, b, raw: mm[0].trim() });
  }
  if (found.length) {
    const f = found[0];
    out.dims = { front: Math.min(f.a, f.b), depth: Math.max(f.a, f.b), raw: f.raw };
    const other = found.filter(g => Math.abs(g.a * g.b - f.a * f.b) > 1);
    if (other.length) out.notes.push('Report me alag-alag dimensions mile: ' + found.map(g => g.raw).join(', ') + ' – sahi wala confirm karein.');
    if (/m/i.test(f.raw.replace(/[0-9.\s'"xX×*]/g, ''))) out.notes.push('Dimensions metre me the – ft me convert kiye (' + f.raw + ').');
  } else out.notes.push('Report me plot ke dimensions nahi mile – pehle dimensions bharein (sirf area ' + (out.docArea || '?') + ' sq.ft diya hai).');

  // floor-wise built-up
  const fb = fullText.match(/FLOOR WISE BUILT-UP AREA([\s\S]*?)(?:Observations|$)/i);
  if (fb) {
    fb[1].split('\n').forEach(l => {
      const r = l.trim().match(/^(G\.?\s*F\.?|F\.?\s*F\.?|S\.?\s*F\.?|T\.?\s*F\.?|GROUND|FIRST|SECOND|THIRD|\d)\S*\s+([\d.]+)\s+([\d.]+)\s*(.*)$/i);
      if (r) {
        const key = r[1].toUpperCase().replace(/[\s.]/g, '');
        const idx = { G: 0, GF: 0, GROUND: 0, '0': 0, FF: 1, FIRST: 1, '1': 1, SF: 2, SECOND: 2, '2': 2, TF: 3, THIRD: 3, '3': 3 }[key];
        if (idx !== undefined) out.builtup.push({ floor: idx, plan: +r[2], site: +r[3], remark: clean(r[4]) });
        if (idx === 3) out.notes.push('Report me T.F. (third floor) bhi hai – abhi G+2 tak support hai.');
      }
    });
  }
  const used = out.builtup.filter(b => b.plan > 0 || b.site > 0).map(b => b.floor);
  out.floors = used.length ? Math.min(3, Math.max(...used) + 1) : 1;
  const bv = i => { const b = out.builtup.find(x => x.floor === i); return b ? (b.plan || b.site || 0) : 0; };
  out.gf = bv(0); out.ff = bv(1); out.sf = bv(2);
  const nf = flat.match(/No\. of floors permissible\s+(\d+)/);
  out.floorsPermissible = nf ? +nf[1] : 0;
  return out;
}

const API = { extract, linesOf };
if (typeof module !== 'undefined' && module.exports) module.exports = API; else G.ReportExtract = API;
})(typeof window !== 'undefined' ? window : globalThis);
