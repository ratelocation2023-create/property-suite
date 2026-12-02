/* Guard for tool pages (Map / Keyplan / 3D):
   - login required, payment gate (no s.s / no reason → page locked)
   - every download / final save is logged (who, when, which case, which data)
   - edit after final/join → reason popup (work continues, admin is alerted)
   - name + address + area + built-up changed together (or property code changed) → fraud popup + HIGH alert */
(function (G) {
'use strict';
const KEYS = {
  map: { name: ['customer', 'owner'], address: ['address'], area: ['docArea'], builtup: ['gf', 'ff', 'sf'], code: ['code'] },
  keyplan: { name: ['customer'], address: ['address'], area: ['area'], code: ['code'] }
};
const LABEL = { name: 'Customer name', address: 'Address', area: 'Area', builtup: 'Built-up', code: 'Property code' };
const $ = id => document.getElementById(id);
const norm = v => String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9.]/g, '');
const num = v => { const m = String(v == null ? '' : v).match(/\d+(?:\.\d+)?/); return m ? +m[0] : null; };

let CASE = null, KIND = '', SNAP = null;

function css() {
  if ($('ueGuardCss')) return;
  const s = document.createElement('style'); s.id = 'ueGuardCss';
  s.textContent = `.ueg-back{position:fixed;inset:0;background:#0b1220cc;z-index:2147483600;display:flex;align-items:center;justify-content:center;padding:16px;font:15px/1.5 Inter,system-ui,sans-serif}
  .ueg-box{background:#fff;color:#121722;border-radius:14px;max-width:520px;width:100%;box-shadow:0 20px 60px #0008;overflow:hidden}
  .ueg-box h3{margin:0;padding:14px 18px;font:600 18px "Space Grotesk",Inter,sans-serif;color:#fff;background:#1d3557;border-bottom:3px solid #b08d57}
  .ueg-box.red h3{background:#9b1c1c}.ueg-box.amber h3{background:#8a5a00}
  .ueg-in{padding:16px 18px;display:grid;gap:10px}.ueg-in p{margin:0}
  .ueg-in textarea{width:100%;min-height:80px;font:inherit;padding:8px 10px;border:1px solid #cfd5dd;border-radius:8px;box-sizing:border-box}
  .ueg-diff{font-size:13px;background:#f6f7f9;border-radius:8px;padding:8px 10px;max-height:160px;overflow:auto}
  .ueg-row{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
  .ueg-row button,.ueg-row a{font:600 14px Inter,sans-serif;border-radius:8px;border:1px solid #cfd5dd;background:#fff;color:#121722;padding:9px 14px;min-height:42px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center}
  .ueg-row .pri{background:#1d3557;color:#fff;border-color:#1d3557}.ueg-row .dang{background:#9b1c1c;color:#fff;border-color:#9b1c1c}
  .ueg-err{color:#9b1c1c;font-size:13px;min-height:1em}
  .ueg-user{font:500 12.5px Inter,sans-serif;color:#fff;opacity:.9;margin-left:auto;padding:4px 10px;border:1px solid #40506a;border-radius:20px;white-space:nowrap}`;
  document.head.appendChild(s);
}
function modal({ title, tone, html, reason, okText, cancelText, noCancel }) {
  css();
  return new Promise(res => {
    const back = document.createElement('div'); back.className = 'ueg-back';
    back.innerHTML = `<div class="ueg-box ${tone || ''}" role="dialog" aria-modal="true"><h3></h3><div class="ueg-in">${html}
      ${reason ? '<label style="font-size:13px;font-weight:600">' + Suite.esc(reason) + '</label><textarea></textarea><div class="ueg-err"></div>' : ''}
      <div class="ueg-row">${noCancel ? '' : '<button type="button" data-v="0">' + Suite.esc(cancelText || 'Cancel') + '</button>'}<button type="button" class="${tone === 'red' ? 'dang' : 'pri'}" data-v="1">${Suite.esc(okText || 'OK')}</button></div></div></div>`;
    back.querySelector('h3').textContent = title;
    document.body.appendChild(back);
    const ta = back.querySelector('textarea'); if (ta) ta.focus();
    back.addEventListener('click', e => {
      const b = e.target.closest('button[data-v]'); if (!b) return;
      if (b.dataset.v === '1' && ta && ta.value.trim().length < 5) { back.querySelector('.ueg-err').textContent = 'Reason likhna zaroori hai (kam se kam 5 akshar).'; return; }
      back.remove(); res(b.dataset.v === '1' ? (ta ? ta.value.trim() : true) : false);
    });
  });
}

function current(kind) {
  const o = {}; Object.values(KEYS[kind]).flat().forEach(k => { const el = $(k); if (el) o[k] = el.value; }); return o;
}
function changed(kind, a, b) {
  const cats = [], diff = {};
  Object.entries(KEYS[kind]).forEach(([cat, keys]) => {
    let hit = false;
    keys.forEach(k => {
      if (!(k in a) && !(k in b)) return;
      const x = a[k], y = b[k];
      const nx = num(x), ny = num(y);
      const same = ['docArea', 'area', 'gf', 'ff', 'sf'].includes(k) ? (nx == null && ny == null) || (nx != null && ny != null && Math.abs(nx - ny) < 0.5) : norm(x) === norm(y);
      if (!same) { hit = true; diff[k] = [String(y == null ? '' : y), String(x == null ? '' : x)]; }
    });
    if (hit) cats.push(cat);
  });
  return { cats, diff };
}
const diffHtml = diff => '<div class="ueg-diff">' + Object.entries(diff).map(([k, [o, n]]) => `<div><b>${Suite.esc(k)}</b>: <s>${Suite.esc(o || '–')}</s> → ${Suite.esc(n || '–')}</div>`).join('') + '</div>';

const Guard = {
  /* call at page start; resolves with the case (or stops the page) */
  async init(kind) {
    KIND = kind;
    const cid = Suite.caseId();
    if (!cid) { location.href = 'index.html'; throw new Error('no case'); }
    await Suite.requireLogin();
    const c = await Suite.get(cid);
    CASE = c;
    const h = document.querySelector('header.strip');
    if (h && Suite.me) { css(); const u = document.createElement('span'); u.className = 'ueg-user'; u.textContent = Suite.me.name + (Suite.isAdmin ? ' · Admin' : ''); h.appendChild(u); }
    if (!c) { await modal({ title: 'Case nahi mila', html: '<p>Ye case aapke account me nahi hai.</p>', okText: 'Dashboard', noCancel: true }); location.href = 'index.html'; throw new Error('no case'); }
    if (!Suite.payOk(c) && !Suite.isAdmin) {
      await modal({ title: 'Payment s.s pehle lagayein', tone: 'amber', okText: 'Dashboard pe jaayein', noCancel: true,
        html: `<p><b>${Suite.esc(c.customer)}</b> (${Suite.esc(c.code || '')}) ke liye abhi payment screenshot nahi laga hai.</p><p>Dashboard pe is case ki row me <b>Payment</b> me s.s daalein – ya "S.s nahi mila" me reason likhein. Uske baad Map, Keyplan aur 3D khulenge.</p>` });
      location.href = 'index.html'; throw new Error('payment gate');
    }
    const w = $('uegWait'); if (w) w.remove();
    if (kind === 'render') Suite.log('render_open', { caseId: c.id, code: c.code, customer: c.customer, detail: '3D render khola' });
    return c;
  },
  /* remember the form as it was when the case opened – later edits are compared to this */
  snapshot() { if (KEYS[KIND]) SNAP = current(KIND); },
  /* before any PDF leaves the tool. action: 'download' | 'final'. Returns { ok, reason } */
  async beforeOutput(action) {
    const c = CASE; if (!c || !KEYS[KIND]) return { ok: true };
    const cur = current(KIND), base = SNAP || cur;
    const { cats, diff } = changed(KIND, cur, base);
    const part = c[KIND], wasFinal = !!(part && part.status === 'final') || !!c.joined;
    const big = ['name', 'address', 'area', 'builtup'].filter(x => cats.includes(x)).length;
    const fraud = (KIND === 'map' ? big >= 3 : big >= 2) || cats.includes('code');
    const what = (KIND === 'map' ? 'Map' : 'Keyplan') + (action === 'final' ? ' final save' : ' PDF download');
    const L = { caseId: c.id, code: c.code, customer: c.customer, kind: KIND, action, diff, cats };
    let reason = '';
    if (fraud) {
      const ok = await modal({ title: 'Ruko – ye check karein', tone: 'red', okText: 'Haan, OK', cancelText: 'Nahi, cancel',
        html: `<p style="font-size:16px"><b>${Suite.esc(Suite.me.name)}</b>, is this a <b>real customer in HomeFirst</b>? Do you sure?</p>
          <p>Is case me ek saath ${cats.map(x => LABEL[x]).join(', ')} badle gaye hain – iske liye naya payment s.s nahi maanga ja raha. Ye kaam admin ke record me jaayega.</p>${diffHtml(diff)}` });
      if (!ok) { await Suite.log('multi_edit_cancel', Object.assign(L, { alert: true, sev: 'med', detail: `${what} se pehle multiple editing (${cats.map(x => LABEL[x]).join(', ')}) – staff ne cancel kiya` })); return { ok: false }; }
      await Suite.log('multi_edit', Object.assign({}, L, { alert: true, sev: 'high', detail: `MULTIPLE EDITING: ${cats.map(x => LABEL[x]).join(', ')} badal ke ${what}` }));
    } else if (wasFinal && cats.length) {
      reason = await modal({ title: 'Admin is edit ko dekh raha hai', tone: 'amber', okText: 'Submit & continue', reason: 'Edit karne ka reason likhein',
        html: `<p>Ye ${c.joined ? 'join ho chuka' : 'final ho chuka'} case hai. Badlav kar sakte hain, lekin ye edit admin ko report hoga.</p>${diffHtml(diff)}` });
      if (!reason) return { ok: false };
      await Suite.log('edit_after_final', Object.assign({}, L, { alert: true, sev: 'med', reason, detail: `${what} – final ke baad edit (${cats.map(x => LABEL[x]).join(', ')}). Reason: ${reason}` }));
    }
    await Suite.log(KIND + '_' + action, Object.assign({}, L, { fields: cur, detail: what + (cats.length ? ' (badla: ' + cats.map(x => LABEL[x]).join(', ') + ')' : '') }));
    if (action === 'final' && !(part && part.status === 'final')) {
      const old = (c.ssPayDates || []).map(d => Pay_daysOld(d)).filter(d => d != null && d > 5);
      if (old.length) await Suite.log('old_ss_map', Object.assign({}, L, { alert: true, sev: 'med', detail: `Map banate waqt payment s.s ${Math.max(...old)} din purana tha – check karein` }));
    }
    return { ok: true, reason };
  },
  /* after a successful final save – reset the baseline */
  done() { SNAP = current(KIND); if (CASE && CASE[KIND]) CASE[KIND].status = 'final'; else if (CASE) CASE[KIND] = { status: 'final' }; },
  /* wrap a page's PDF function (window[name]) so every download passes the guard */
  wrap(name) {
    const orig = G[name]; if (typeof orig !== 'function' || orig._guarded) return;
    const w = async function (...a) { const r = await Guard.beforeOutput('download'); if (!r.ok) return; return orig.apply(this, a); };
    w._guarded = true; G[name] = w;
  },
  modal
};
/* cover the tool until login + payment check pass */
function showWait() {
  if (!Suite.caseId() || $('uegWait')) return;
  css(); const d = document.createElement('div'); d.id = 'uegWait'; d.className = 'ueg-back';
  d.innerHTML = '<div class="ueg-box"><h3>UE Property Suite</h3><div class="ueg-in"><p>Login aur payment check ho raha hai…</p></div></div>';
  document.body.appendChild(d);
}
if (document.body) showWait(); else document.addEventListener('DOMContentLoaded', showWait);
function Pay_daysOld(d) { if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null; return Math.floor((Date.now() - new Date(d + 'T12:00:00')) / 86400000); }
G.Guard = Guard;
})(window);
