UE PROPERTY SUITE
=================
Ek dashboard jisme report upload karte hi har case ki row banti hai:
Customer | Map | Keyplan | Download join | 3D render

NAYA (v6): Login + Payment s.s + Admin
  SETUP.txt me Firebase + GitHub Pages ka step-by-step hai – pehle wahi padhein.
  index.html   Login + case register (Report → Payment s.s → Map/Keyplan/Join/3D)
  admin.html   Admin dashboard (payment s.s list, pending, alerts, activity, staff logins, PDF verify, keys)
  firestore.rules  Firebase security rules (Console me paste karni hain)
  shared/firebase-config.js  apne Firebase project ki details yahan
  shared/pay.js    payment s.s padhna / duplicate rokna   shared/guard.js  map/keyplan pe lock + edit alerts

FILES
  index.html          Dashboard (yahin se sab shuru hota hai)
  map.html            Map  = Plan Drawing Generator (A3 naksha + CAD editor)
  keyplan.html        Keyplan = Key Location Plan (Google Maps route + satellite)
  render3d.html       3D Render = UE Architecture AI
  shared/             Common code (case store, report reader, keyplan engine)

PURANA TAREEKA (ab login ke bina nahi chalega – niche ki 2 heading sirf reference)
SABSE AASAN (testing)
  Zip ko Extract karein → folder me index.html pe double-click (Chrome me khulega).
  Pehli baar me API key wala box khulega – keys daalein, "Keys check karein" dabayein, Save.
  Note: double-click wale tareeke me Google key pe "website restriction" mat lagayein
  (wo restriction sirf live website ke liye hai).

CHALANE KA TAREEKA (live)
  Poora folder kisi static hosting pe daal dein – GitHub Pages ya Firebase Hosting.
  Saare page ek hi website (same origin) se khulne chahiye, tabhi cases sab pages me dikhenge.

API KEYS (Dashboard → Settings)
  Google Maps key: Google Cloud Console me Places API (New), Routes API, Maps Static API enable karein.
    Key ko "HTTP referrers" se apni website ke domain tak restrict karein, aur Budget alert lagayein.
  Anthropic key: Map ke AI buttons, Keyplan ka "Photos se AI suggestion" aur 3D render ke liye.
  Keys sirf usi browser ke localStorage me rehti hain.

DATA KAHAN REHTA HAI
  Cases, reports aur final PDFs browser ke IndexedDB me save hote hain (isi computer + isi browser me).
  Doosre computer / staff ke saath share karne ke liye agla step: Firebase (Firestore + Storage) jodna.

FLOW
  1. Report PDF upload → row (customer naam report se)
  2. Map → drawing check → "Final karke Dashboard pe save karein"
  3. Keyplan → landmark "Google pe dhoondo" → "Google se route nikalo" → "Satellite view lao" → approve → save
  4. Download join → Map + Keyplan ek hi PDF
  5. 3D render → Map final hone ke baad hi khulta hai; final drawing apne aap 3D tool me load hoti hai
