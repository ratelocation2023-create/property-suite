/* Payment screenshot engine – read (AI/OCR), check, de-duplicate, save.
   Screenshots are compressed and stored inside Firestore (no Firebase Storage needed → free plan). */
(function (G) {
'use strict';
const MAX_SS = 2, OLD_DAYS = 5;
const MARKERS = ['Photoshop', 'GIMP', 'Canva', 'PicsArt', 'Snapseed', 'Lightroom', 'Pixlr', 'Fotor', 'Inshot', 'InShot', 'Meitu', 'c2pa', 'C2PA', 'jumbf',
  'DALL-E', 'DALL·E', 'Midjourney', 'Stable Diffusion', 'StableDiffusion', 'Firefly', 'OpenAI', 'ChatGPT', 'Gemini', 'Imagen', 'Google AI', 'trainedAlgorithmicMedia', 'Ideogram', 'Leonardo'];

function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Image khul nahi payi – PNG/JPG screenshot daalein.')); i.src = src; });
}
function fileURL(f) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); }); }
function jpeg(img, maxDim, q) {
  const s = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = document.createElement('canvas'); cv.width = Math.round(img.naturalWidth * s); cv.height = Math.round(img.naturalHeight * s);
  const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(img, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', q);
}
/* look for editor / AI-generator fingerprints in the file's metadata */
async function scanMeta(file) {
  const buf = new Uint8Array(await file.slice(0, 262144).arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode.apply(null, buf.subarray(i, i + 8192));
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 65536)).arrayBuffer());
  for (let i = 0; i < tail.length; i += 8192) s += String.fromCharCode.apply(null, tail.subarray(i, i + 8192));
  return MARKERS.filter(m => s.includes(m));
}
const normUtr = u => String(u || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function utrValid(u) {
  u = normUtr(u);
  return /^\d{12}$/.test(u) || /^[A-Z]{4}[A-Z0-9]{8,18}$/.test(u) || /^\d{16,22}$/.test(u) || /^[A-Z0-9]{12,35}$/.test(u) && /\d{6,}/.test(u);
}
function todayISO() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function daysOld(dateISO, ref) {
  if (!dateISO || !/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return null;
  const d = new Date(dateISO + 'T12:00:00'), r = ref ? new Date(ref) : new Date();
  return Math.floor((r - d) / 86400000);
}

const PROMPT = (today) => `You are checking a payment proof screenshot for an Indian property valuation office.
Today is ${today} (India). Read the screenshot carefully and return this JSON:
{
 "is_payment_proof": true/false,            // is this a UPI / bank transfer receipt at all?
 "status": "success" | "failed" | "pending" | "unknown",
 "app": "PhonePe" | "Google Pay" | "Paytm" | "BHIM" | "Bank app" | "NEFT/IMPS/RTGS" | "Other",
 "amount": number or null,                  // rupees, digits only
 "utr": "string or null",                   // UTR / UPI Ref No / UPI transaction ID / RRN / bank reference. Copy EXACTLY, digits only for UPI (usually 12 digits). Do NOT use app-internal order ids like "T2412..." if a UTR/UPI ref is also shown.
 "txn_id": "string or null",                // any other transaction id shown
 "payer_name": "string or null", "payer_upi": "string or null",
 "payee_name": "string or null", "payee_upi": "string or null",   // UPI ids look like name@bank
 "date": "YYYY-MM-DD or null",              // payment date; if year missing assume the most recent past date
 "time": "HH:MM or null",
 "tamper_risk": 0-100,                      // how likely this image is edited, fake, a template or AI-generated
 "tamper_signs": ["short reasons"],         // e.g. mismatched fonts, misaligned digits, wrong UTR length, impossible date, blurry patch, generic template look
 "notes": "short note"
}
Never guess digits you cannot read – use null instead.`;

const Pay = {
  MAX_SS, OLD_DAYS, normUtr, utrValid, daysOld,
  /* 1. local prep: hash, metadata, compressed copies */
  async prepare(file) {
    if (!/^image\//.test(file.type)) throw new Error(file.name + ': sirf image (PNG/JPG) screenshot daalein.');
    if (file.size > 15 * 1024 * 1024) throw new Error(file.name + ': file bahut badi hai (15 MB se kam).');
    const [sha, meta, src] = await Promise.all([Suite.sha256(file), scanMeta(file), fileURL(file)]);
    const img = await loadImg(src);
    let q = 0.72, store = jpeg(img, 1400, q);
    while (store.length > 650000 && q > 0.35) { q -= 0.1; store = jpeg(img, 1200, q); }
    return { file, name: file.name, sha, meta, w: img.naturalWidth, h: img.naturalHeight, ocrSrc: jpeg(img, 1600, 0.85), store, thumb: jpeg(img, 180, 0.6) };
  },
  /* 2. AI read */
  async read(prep) {
    const r = await Suite.claudeJSON(PROMPT(todayISO()), [prep.ocrSrc]);
    r.utr = r.utr ? normUtr(r.utr) : null;
    r.amount = r.amount == null || r.amount === '' ? null : +String(r.amount).replace(/[^0-9.]/g, '') || null;
    r.tamper_risk = Math.max(0, Math.min(100, +r.tamper_risk || 0));
    r.tamper_signs = Array.isArray(r.tamper_signs) ? r.tamper_signs : [];
    return r;
  },
  /* 3. checks – returns { block, flags[], notes[] } */
  check(prep, r, edited) {
    const flags = [], notes = [];
    if (!r.is_payment_proof) return { block: 'Ye payment ka screenshot nahi lag raha. Sahi payment s.s daalein.', flags, notes };
    if (r.status === 'failed') return { block: 'Ye payment FAILED dikha raha hai. Successful payment ka s.s laayein.', flags, notes };
    if (r.status === 'pending') return { block: 'Payment PENDING dikha raha hai. Payment complete hone ka s.s laayein.', flags, notes };
    if (!r.utr || !utrValid(r.utr)) return { block: 'Is s.s me UTR / UPI Ref number nahi dikh raha. Pehle sahi s.s le kar aao jisme UTR number saaf dikhe.', flags, notes };
    if (!r.amount) { flags.push('no_amount'); notes.push('Amount nahi padha gaya'); }
    if (!r.payee_upi && !r.payer_upi && r.app !== 'NEFT/IMPS/RTGS') { flags.push('no_upi'); notes.push('UPI ID nahi dikhi'); }
    const d = daysOld(r.date);
    if (d == null) { flags.push('no_date'); notes.push('Payment date nahi padhi gayi'); }
    else if (d > OLD_DAYS) { flags.push('old'); notes.push(`Payment ${d} din purana hai (${r.date})`); }
    else if (d < -1) { flags.push('future'); notes.push('Payment date aage ki hai (' + r.date + ')'); }
    if (r.tamper_risk >= 50 || prep.meta.length) {
      flags.push('suspect');
      notes.push('Fake/edited ho sakta hai: ' + [...(r.tamper_risk >= 50 ? ['AI risk ' + r.tamper_risk + '%'] : []), ...r.tamper_signs.slice(0, 3), ...(prep.meta.length ? ['file me ' + prep.meta.join(', ') + ' ka nishaan'] : [])].join('; '));
    }
    if (edited && edited.length) { flags.push('edited'); notes.push('Staff ne haath se badla: ' + edited.join(', ')); }
    return { block: null, flags, notes };
  },
  /* has this UTR / exact image been used before? → info or null */
  async usedBefore(utr, sha) {
    const db = Suite.db;
    const [u, h] = await Promise.all([db.collection('utrIndex').doc(normUtr(utr) || '-').get(), db.collection('hashIndex').doc(sha).get()]);
    if (u.exists) return Object.assign({ via: 'UTR ' + normUtr(utr) }, u.data());
    if (h.exists) return Object.assign({ via: 'same image file' }, h.data());
    return null;
  },
  dupMessage(info) {
    return `Ye s.s already used hai (${info.via}) – case: ${info.customer || '?'}, property code ${info.code || '?'}, ${info.byName || ''} ne ${Suite.fmtDT(info.at)} ko lagaya tha. Is s.s se aage kaam nahi hoga.`;
  },
  async logDup(c, info) {
    await Suite.log('dup_ss', { caseId: c.id, code: c.code, customer: c.customer, alert: true, sev: 'high',
      detail: `Purana s.s dobara lagane ki koshish (${info.via}). Pehle use hua: ${info.customer || '?'} / ${info.code || '?'} by ${info.byName || '?'} on ${Suite.fmtDT(info.at)}` });
  },
  /* 4. save one screenshot to a case (atomic: duplicate-proof) */
  async save(c, prep, r, chk) {
    const db = Suite.db, at = Suite.nowISO(), utr = normUtr(r.utr);
    const ssRef = db.collection('screenshots').doc(), imgRef = db.collection('ssimg').doc(ssRef.id);
    const caseRef = db.collection('cases').doc(c.id), utrRef = db.collection('utrIndex').doc(utr), hashRef = db.collection('hashIndex').doc(prep.sha);
    const idx = { ssId: ssRef.id, caseId: c.id, code: c.code || '', customer: c.customer || '', by: Suite.user.uid, byName: Suite.me.name, at };
    const meta = {
      caseId: c.id, code: c.code || '', customer: c.customer || '', by: Suite.user.uid, byName: Suite.me.name, at,
      utr, amount: r.amount || 0, app: r.app || '', status: r.status || '', payDate: r.date || '', payTime: r.time || '',
      payerName: r.payer_name || '', payerUpi: r.payer_upi || '', payeeName: r.payee_name || '', payeeUpi: r.payee_upi || '', txnId: r.txn_id || '',
      tamperRisk: r.tamper_risk || 0, tamperSigns: r.tamper_signs || [], meta: prep.meta, flags: chk.flags, notes: chk.notes,
      sha: prep.sha, fileName: prep.name, thumb: prep.thumb, verified: false
    };
    await db.runTransaction(async tx => {
      const cs = await tx.get(caseRef), u = await tx.get(utrRef), h = await tx.get(hashRef);
      if (!cs.exists) throw new Error('Case nahi mila');
      if (u.exists) throw Object.assign(new Error('dup'), { code: 'dup-ss', info: Object.assign({ via: 'UTR ' + utr }, u.data()) });
      if (h.exists) throw Object.assign(new Error('dup'), { code: 'dup-ss', info: Object.assign({ via: 'same image file' }, h.data()) });
      const d = cs.data(), ids = d.ssIds || [];
      if (ids.length >= MAX_SS) throw new Error('Is case me pehle se ' + MAX_SS + ' s.s lage hain.');
      tx.set(ssRef, meta);
      tx.set(imgRef, { caseId: c.id, by: Suite.user.uid, at, img: prep.store });
      tx.set(utrRef, idx);
      tx.set(hashRef, idx);
      tx.update(caseRef, {
        ssIds: ids.concat(ssRef.id), ssTotal: (+d.ssTotal || 0) + (+r.amount || 0),
        ssPayDates: (d.ssPayDates || []).concat(r.date || ''), ssFlags: [...new Set((d.ssFlags || []).concat(chk.flags))],
        payState: 'paid', payAt: at, updated: at
      });
    });
    await Suite.log('ss_uploaded', { caseId: c.id, code: c.code, customer: c.customer, detail: `Payment s.s: ${Suite.inr(r.amount)} · UTR ${utr} · ${r.app || ''}${r.date ? ' · ' + r.date : ''}` });
    if (chk.flags.length) {
      const sev = chk.flags.includes('suspect') ? 'high' : (chk.flags.includes('old') || chk.flags.includes('edited') || chk.flags.includes('future')) ? 'med' : 'low';
      await Suite.log('ss_flag', { caseId: c.id, code: c.code, customer: c.customer, alert: sev !== 'low', sev, flags: chk.flags, ssId: ssRef.id, detail: chk.notes.join(' | ') + ` (UTR ${utr})` });
    }
    return ssRef.id;
  },
  /* no s.s yet – staff writes a reason and can work immediately; admin sees it as "payment pending" */
  async noSs(c, reason) {
    const at = Suite.nowISO();
    await Suite.db.collection('cases').doc(c.id).update({ payState: 'reason', noSs: { reason, at, by: Suite.user.uid, byName: Suite.me.name }, updated: at });
    await Suite.log('no_ss', { caseId: c.id, code: c.code, customer: c.customer, alert: true, sev: 'med', detail: 'S.s nahi mila – reason: ' + reason });
  }
};
G.Pay = Pay;
})(window);
