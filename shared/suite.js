/* UE Property Suite – shared core.
   - Login (Firebase Auth), roles (admin / staff)
   - Case records live in Firestore (shared: admin sees everything)
   - Heavy files (report PDF, final Map/Keyplan PDFs, keyplan satellite/CAD) stay in this
     browser's IndexedDB to keep Firebase on the FREE plan.
   - Activity / alert log, settings (API keys) from Firestore.
   All pages (dashboard, admin, map, keyplan, 3D) load this file. */
(function (G) {
'use strict';

/* ---------------- local IndexedDB (heavy blobs) ---------------- */
const DB = 'ue-suite', OLD = 'cases', LOC = 'local';
let dbp = null;
function idb() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains(OLD)) d.createObjectStore(OLD, { keyPath: 'id' });
      if (!d.objectStoreNames.contains(LOC)) d.createObjectStore(LOC, { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function itx(store, mode, fn) {
  const d = await idb();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Storage aborted'));
  });
}
const local = {
  get: id => itx(LOC, 'readonly', s => s.get(id)),
  all: () => itx(LOC, 'readonly', s => s.getAll()),
  put: v => itx(LOC, 'readwrite', s => s.put(v)),
  del: id => itx(LOC, 'readwrite', s => s.delete(id)),
  oldAll: () => itx(OLD, 'readonly', s => s.getAll()),
  oldDel: id => itx(OLD, 'readwrite', s => s.delete(id))
};

const ls = {
  get: k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
  set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} }
};

/* ---------------- Firebase ---------------- */
let app = null, auth = null, fs = null, readyP = null;
const PAY_OK = ['paid', 'reason', 'legacy', 'cleared'];
const KP_HEAVY = ['clicks', 'names', 'sat', 'cadOps', 'form', 'grid'];
const nowISO = () => new Date().toISOString();

function configured() {
  const c = G.UE_FIREBASE_CONFIG;
  return !!(c && c.apiKey && !/^PASTE/.test(c.apiKey) && c.projectId && !/^PASTE/.test(c.projectId));
}
function init() {
  if (app) return true;
  if (!G.firebase) throw Object.assign(new Error('Firebase load nahi hua – internet check karke page reload karein.'), { code: 'no-sdk' });
  if (!configured()) throw Object.assign(new Error('Firebase config nahi bhara – shared/firebase-config.js me apne project ki details daalein (SETUP.txt dekhein).'), { code: 'no-config' });
  app = firebase.apps.length ? firebase.app() : firebase.initializeApp(G.UE_FIREBASE_CONFIG);
  auth = firebase.auth(); fs = firebase.firestore();
  return true;
}

/* split a full case object into Firestore part + local (heavy) part */
function pack(c) {
  const loc = { id: c.id };
  const rem = {};
  Object.keys(c).forEach(k => {
    if (['report', 'map', 'keyplan', 'pdfLocal'].includes(k)) return;
    const v = c[k];
    if (v === undefined || v instanceof Blob) return;
    rem[k] = v;
  });
  if (c.report) loc.report = c.report;
  if (c.map) {
    const m = Object.assign({}, c.map);
    if (m.pdf) loc.mapPdf = m.pdf;
    delete m.pdf;
    const top = { status: m.status || '', saved: m.saved || '', savedBy: m.savedBy || '', savedByName: m.savedByName || '', hash: m.hash || '', fields: m.fields || {} };
    delete m.status; delete m.saved; delete m.savedBy; delete m.savedByName; delete m.hash; delete m.fields;
    top.j = JSON.stringify(m);
    rem.map = top;
  }
  if (c.keyplan) {
    const k = Object.assign({}, c.keyplan), heavy = {};
    if (k.pdf) loc.kpPdf = k.pdf;
    delete k.pdf;
    KP_HEAVY.forEach(h => { if (k[h] !== undefined) { heavy[h] = k[h]; delete k[h]; } });
    loc.kpHeavy = heavy;
    const top = { status: k.status || '', saved: k.saved || '', savedBy: k.savedBy || '', savedByName: k.savedByName || '', hash: k.hash || '',
      fields: heavy.form ? pick(heavy.form, ['customer', 'code', 'address', 'area']) : {} };
    delete k.status; delete k.saved; delete k.savedBy; delete k.savedByName; delete k.hash;
    top.j = JSON.stringify(k);
    rem.keyplan = top;
  }
  return { rem: JSON.parse(JSON.stringify(rem)), loc };
}
function pick(o, keys) { const r = {}; keys.forEach(k => { if (o && o[k] !== undefined) r[k] = String(o[k]); }); return r; }
function unpack(rem, loc) {
  const c = Object.assign({}, rem);
  loc = loc || {};
  c.report = loc.report || null;
  if (rem.map && rem.map.status) {
    let extra = {}; try { extra = JSON.parse(rem.map.j || '{}'); } catch (e) {}
    c.map = Object.assign(extra, { status: rem.map.status, saved: rem.map.saved, savedBy: rem.map.savedBy, savedByName: rem.map.savedByName, hash: rem.map.hash, fields: rem.map.fields || {} });
    c.map.pdf = loc.mapPdf || null;
  } else c.map = null;
  if (rem.keyplan && rem.keyplan.status) {
    let extra = {}; try { extra = JSON.parse(rem.keyplan.j || '{}'); } catch (e) {}
    c.keyplan = Object.assign(extra, loc.kpHeavy || {}, { status: rem.keyplan.status, saved: rem.keyplan.saved, savedBy: rem.keyplan.savedBy, savedByName: rem.keyplan.savedByName, hash: rem.keyplan.hash, fields: rem.keyplan.fields || {} });
    c.keyplan.pdf = loc.kpPdf || null;
  } else c.keyplan = null;
  return c;
}

const Suite = {
  GKEY: 'ue_suite_gmaps_key',
  AKEY: 'ue_arch_api_key',
  MKEY: 'ue_arch_model',
  PAY_OK,
  user: null, me: null,
  get isAdmin() { return !!(Suite.me && Suite.me.role === 'admin'); },
  get db() { init(); return fs; },
  get auth() { init(); return auth; },
  configured,
  local,
  nowISO,

  /* resolves once: { user, me } (me = users/{uid} profile) – user null when logged out */
  ready() {
    if (readyP) return readyP;
    readyP = (async () => {
      init();
      const u = await new Promise(res => { const off = auth.onAuthStateChanged(x => { off(); res(x); }); });
      if (!u) return { user: null, me: null };
      let me = null;
      try { const s = await fs.collection('users').doc(u.uid).get(); me = s.exists ? Object.assign({ uid: u.uid }, s.data()) : null; } catch (e) { me = null; }
      if (!me || me.active === false) {
        await auth.signOut();
        throw Object.assign(new Error(me ? 'Aapka account band (inactive) hai – admin se baat karein.' : 'Is login ka staff profile nahi mila – admin se account banwayein.'), { code: 'no-profile' });
      }
      Suite.user = u; Suite.me = me;
      await Suite.loadConfig().catch(() => {});
      return { user: u, me };
    })();
    return readyP;
  },
  /* for tool pages: must be logged in, otherwise back to login */
  async requireLogin() {
    let r;
    try { r = await Suite.ready(); } catch (e) { location.href = 'index.html'; throw e; }
    if (!r.user) { location.href = 'index.html'; throw new Error('login required'); }
    return r;
  },
  async login(email, pass) { init(); await auth.signInWithEmailAndPassword(email.trim(), pass); readyP = null; return Suite.ready(); },
  async logout() { try { await Suite.log('logout', {}); } catch (e) {} init(); await auth.signOut(); location.href = 'index.html'; },

  async loadConfig() {
    const s = await fs.collection('config').doc('app').get();
    if (!s.exists) return {};
    const c = s.data() || {};
    if (c.gkey !== undefined) ls.set(Suite.GKEY, c.gkey || '');
    if (c.akey !== undefined) ls.set(Suite.AKEY, c.akey || '');
    if (c.model) ls.set(Suite.MKEY, c.model);
    return c;
  },
  async saveConfig(c) {
    await fs.collection('config').doc('app').set(Object.assign({ updated: nowISO(), updatedBy: Suite.me.name }, c), { merge: true });
    await Suite.loadConfig();
  },

  /* ---------------- activity / alerts ---------------- */
  async log(type, o = {}) {
    if (!Suite.user) return;
    const d = Object.assign({ type, at: nowISO(), by: Suite.user.uid, byName: (Suite.me && Suite.me.name) || Suite.user.email,
      caseId: '', code: '', customer: '', detail: '', alert: false, sev: 'info', ack: false }, o);
    try { await fs.collection('logs').add(JSON.parse(JSON.stringify(d))); } catch (e) { console.warn('log failed', e); }
  },

  /* ---------------- cases ---------------- */
  codeKey: code => String(code || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''),
  async all() {
    await Suite.ready();
    let q = fs.collection('cases');
    const snap = Suite.isAdmin ? await q.orderBy('created', 'desc').limit(1000).get() : await q.where('createdBy', '==', Suite.user.uid).get();
    const locs = {}; (await local.all().catch(() => [])).forEach(l => { locs[l.id] = l; });
    return snap.docs.map(d => unpack(Object.assign({ id: d.id }, d.data()), locs[d.id])).sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  },
  async get(id) {
    await Suite.ready();
    let s;
    try { s = await fs.collection('cases').doc(id).get(); } catch (e) { return null; }
    if (!s.exists) return null;
    const loc = await local.get(id).catch(() => null);
    return unpack(Object.assign({ id }, s.data()), loc);
  },
  async put(c) {
    const { rem, loc } = pack(c);
    await local.put(loc);
    await fs.collection('cases').doc(c.id).set(rem, { merge: true });
  },
  async patch(id, fn) {
    const c = await Suite.get(id);
    if (!c) throw new Error('Case nahi mila');
    fn(c); c.updated = nowISO();
    const { rem, loc } = pack(c);
    const old = await local.get(id).catch(() => null);
    await local.put(Object.assign({}, old || {}, loc));
    const upd = { updated: rem.updated };
    ['map', 'keyplan', 'joined'].forEach(k => { if (rem[k] !== undefined) upd[k] = rem[k]; });
    await fs.collection('cases').doc(id).update(upd);
    return c;
  },
  /* new case from a report: property code must be unique (propIndex) */
  async createCase(file, r, extra = {}) {
    await Suite.ready();
    const key = Suite.codeKey(r.code);
    if (!key) throw Object.assign(new Error('Report me Property Code nahi mila – sahi HomeFirst report daalein.'), { code: 'no-code' });
    const id = Suite.newId(), at = nowISO();
    const pref = fs.collection('propIndex').doc(key), cref = fs.collection('cases').doc(id);
    const doc = {
      code: r.code, customer: r.customer || r.owner || file.name.replace(/\.pdf$/i, ''), owner: r.owner || '', address: r.address || '',
      visitDate: r.visitDate || '', reportDate: r.reportDate || '', fileName: file.name,
      base: { customer: r.customer || '', owner: r.owner || '', address: r.address || '', docArea: String(r.docArea || ''), gf: String(r.gf || ''), ff: String(r.ff || ''), sf: String(r.sf || ''), code: r.code },
      created: at, updated: at, createdBy: Suite.user.uid, createdByName: Suite.me.name,
      payState: extra.payState || 'none', ssIds: [], ssTotal: 0, ssPayDates: [], noSs: null, alerts: 0
    };
    await fs.runTransaction(async tx => {
      const p = await tx.get(pref);
      if (p.exists) { const d = p.data(); throw Object.assign(new Error('dup'), { code: 'dup-code', info: d }); }
      tx.set(pref, { caseId: id, code: r.code, customer: doc.customer, by: Suite.user.uid, byName: Suite.me.name, at });
      tx.set(cref, doc);
    });
    await local.put({ id, report: file });
    await Suite.log('case_created', { caseId: id, code: r.code, customer: doc.customer, detail: 'Report upload: ' + file.name + (extra.payState === 'legacy' ? ' (purana case import)' : '') });
    return Object.assign({ id }, doc, { report: file, map: null, keyplan: null });
  },
  async attachReport(id, file) {
    const old = await local.get(id).catch(() => null);
    await local.put(Object.assign({}, old || { id }, { report: file }));
  },
  async del(id) {
    const c = await Suite.get(id);
    if (!c) return;
    const b = fs.batch();
    b.delete(fs.collection('cases').doc(id));
    const k = Suite.codeKey(c.code); if (k) b.delete(fs.collection('propIndex').doc(k));
    await b.commit();
    await local.del(id).catch(() => {});
    await Suite.log('case_deleted', { caseId: id, code: c.code, customer: c.customer, detail: 'Case delete kiya (property code ab dobara use ho sakta hai)', alert: true, sev: 'med' });
  },
  payOk: c => !!c && PAY_OK.includes(c.payState),

  newId: () => Date.now().toString(36) + '-' + Math.random().toString(16).slice(2, 8),
  caseId: () => new URLSearchParams(location.search).get('case'),
  key: k => ls.get(k),
  setKey: (k, v) => ls.set(k, (v || '').trim()),
  model: () => ls.get('ue_arch_model') || 'claude-sonnet-5-5',

  async sha256(data) {
    const buf = data instanceof Blob ? await data.arrayBuffer() : data;
    const h = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  },

  /* ---------- PDF reading (same item format the plan generator uses) ---------- */
  async pdfDoc(blob) {
    if (!G.pdfjsLib) throw new Error('PDF reader load nahi hua – internet check karke page reload karein.');
    const buf = await blob.arrayBuffer();
    return pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  },
  async readPdf(blob) {
    const doc = await Suite.pdfDoc(blob), pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const pg = await doc.getPage(p), vp = pg.getViewport({ scale: 1 }), tc = await pg.getTextContent();
      pages.push(tc.items.filter(i => i.str && i.str.trim()).map(i => ({ s: i.str, x: i.transform[4], y: vp.height - i.transform[5] })));
    }
    return { doc, pages };
  },
  async photoPages(doc, pages, maxW = 900) {
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      if ((pages[p - 1] || []).length > 25) continue;
      const pg = await doc.getPage(p), vp0 = pg.getViewport({ scale: 1 });
      const sc = Math.min(2, maxW / vp0.width), vp = pg.getViewport({ scale: sc });
      const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
      await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      out.push({ page: p, url: cv.toDataURL('image/jpeg', 0.82) });
    }
    return out;
  },

  /* ---------- Anthropic (direct from browser with the office key) ---------- */
  async claude(body) {
    const k = ls.get(Suite.AKEY);
    if (!k) throw new Error('Anthropic API key nahi hai – Admin → Settings me daalein.');
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': k, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify(Object.assign({ model: Suite.model(), max_tokens: 4000 }, body))
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || ('Claude API error ' + r.status));
    return j;
  },
  async claudeJSON(prompt, images = []) {
    const content = [];
    for (const im of images) {
      const d = await Suite.toB64Image(im);
      content.push({ type: 'image', source: { type: 'base64', media_type: d.type, data: d.data } });
    }
    content.push({ type: 'text', text: prompt + '\n\nReply with ONLY valid JSON – no prose, no code fences.' });
    const j = await Suite.claude({ max_tokens: 4000, messages: [{ role: 'user', content }] });
    const t = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    const m = t.match(/[\[{][\s\S]*[\]}]/);
    return JSON.parse(m ? m[0] : t);
  },
  async toB64Image(src) {
    let url = typeof src === 'string' ? src : null;
    if (!url) {
      const ok = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(src.type);
      if (ok) url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(src); });
      else {
        const bmp = await createImageBitmap(src), cv = document.createElement('canvas');
        cv.width = bmp.width; cv.height = bmp.height; cv.getContext('2d').drawImage(bmp, 0, 0);
        url = cv.toDataURL('image/jpeg', 0.85);
      }
    }
    const m = url.match(/^data:([^;]+);base64,(.*)$/);
    return { type: m[1], data: m[2] };
  },

  download(blob, name) {
    const u = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 4000);
  },
  safeName: s => String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, ''),
  esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  fmtDT: iso => { if (!iso) return '–'; const d = new Date(iso); return isNaN(d) ? String(iso) : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }); },
  fmtD: iso => { if (!iso) return '–'; const d = new Date(iso); return isNaN(d) ? String(iso) : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); },
  inr: n => '₹' + (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })
};
G.Suite = Suite;
})(window);
