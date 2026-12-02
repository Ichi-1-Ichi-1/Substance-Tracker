// Automatisierte mathematische Tests des PK-Modells gegen analytisch berechnete Referenzwerte.
// Lauf: node tests/pk.test.mjs   (kein npm-Paket nötig)
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const PK = require('../pk-model.js');

let pass = 0;
const approx = (a, b, eps = 1e-9, msg = '') => { assert.ok(Math.abs(a - b) <= eps, `${msg} got ${a}, want ${b}`); pass++; };
const H = h => ({ amount: undefined });
const dose = (amount, hoursAgoFromT0, unit = 'mg') => ({ amount, unit, tMs: hoursAgoFromT0 });
const LN2 = Math.LN2;

// ---- 1. Einheiten-Normalisierung ----
approx(PK.massToMg(1, 'g'), 1000, 1e-12, 'g→mg');
approx(PK.massToMg(500, 'mcg'), 0.5, 1e-12, 'mcg→mg');
approx(PK.massToMg(250, 'mg'), 250, 1e-12, 'mg→mg');
assert.equal(PK.massToMg(3, 'IE'), null, 'IE darf nicht in mg umgerechnet werden'); pass++;
assert.equal(PK.massToMg(1, 'ml'), null, 'ml nicht in mg'); pass++;

// ---- 2. Estermassen-Faktor exakt (Molmassen aus PubChem) ----
const te = PK.paramsFor({ name: 'Testosteron Enanthat', h: 108 });
approx(te.factor, 288.42 / 400.59, 1e-12, 'TE factor = MW(T)/MW(TE)');
assert.equal(te.kind, 'depot'); pass++;
assert.equal(te.active, 'Testosteron'); pass++;
const dec = PK.paramsFor({ name: 'Nandrolon Decanoat', h: 144 });
approx(dec.factor, 274.40 / 428.65, 1e-12, 'Deca factor');
assert.equal(dec.absH, 144); assert.equal(dec.elimH, 4.3); pass += 2;

// ---- 3. Instant-Modell: einfacher exponentieller Zerfall ----
const ip = PK.paramsFor({ name: 'Ibuprofen-Test', h: 24 }); // kein Overlay → instant, elimH 24
approx(PK.bodyActiveMg([dose(100, 0)], ip, 0), 100, 1e-9, 'instant t=0');
approx(PK.bodyActiveMg([dose(100, 0)], ip, 24 * 3.6e6), 50, 1e-9, 'instant 1 HWZ');
approx(PK.bodyActiveMg([dose(100, 0)], ip, 48 * 3.6e6), 25, 1e-9, 'instant 2 HWZ');
// Kumulation zweier Dosen
approx(PK.bodyActiveMg([dose(100, 0), dose(100, 24 * 3.6e6)], ip, 24 * 3.6e6), 150, 1e-9, 'instant kumuliert');

// ---- 4. Depot: Restmenge zerfällt mit Resorptions-HWZ ----
const dp = PK.paramsFor({ name: 'Testosteron Enanthat', h: 108 }); // absH 108
approx(PK.depotMg([dose(250, 0)], dp, 0), 250, 1e-9, 'depot t=0 = volle Estermasse');
approx(PK.depotMg([dose(250, 0)], dp, 108 * 3.6e6), 125, 1e-9, 'depot nach 1 absH = Hälfte');
approx(PK.depotMg([dose(250, 0)], dp, 216 * 3.6e6), 62.5, 1e-9, 'depot nach 2 absH = Viertel');

// ---- 5. Depot: Bateman-Funktion gegen unabhängig neu berechnete Formel ----
{
  const ka = LN2 / dp.absH, ke = LN2 / dp.elimH, tau = 72; // 3 Tage
  const expected = 250 * dp.F * dp.factor * (ka / (ka - ke)) * (Math.exp(-ke * tau) - Math.exp(-ka * tau));
  approx(PK.bodyActiveMg([dose(250, 0)], dp, tau * 3.6e6), expected, 1e-9, 'Bateman = Referenzformel');
  // Bateman startet bei 0
  approx(PK.bodyActiveMg([dose(250, 0)], dp, 0), 0, 1e-9, 'Bateman A(0)=0');
}

// ---- 6. Freisetzungsrate = ka·Depot·factor·24 (mg aktiv/Tag) ----
{
  const ka = LN2 / dp.absH;
  const d0 = PK.depotMg([dose(250, 0)], dp, 0);
  approx(PK.releaseMgPerDay([dose(250, 0)], dp, 0), ka * d0 * dp.factor * 24, 1e-9, 'release rate');
}

// ---- 7. terminalH: Depot = Resorption, Instant = Elimination ----
assert.equal(dp.terminalH, 108, 'depot terminal = absH'); pass++;
assert.equal(ip.terminalH, 24, 'instant terminal = elimH'); pass++;
approx(PK.inBloodHours(dp), 540, 1e-9, 'im Blut = 5× terminalH');

// ---- 8. Nicht-Massen-Einheit (IE): Instant-Rohmodell ----
const hgh = PK.paramsFor({ name: 'HGH-Test', h: 3 });
{
  const r = PK.rawBody([dose(4, 0, 'IE')], hgh, 3 * 3.6e6);
  approx(r.value, 2, 1e-9, 'IE Rohzerfall 1 HWZ'); assert.equal(r.unit, 'IE'); pass++;
}
// Gemischte Nicht-Massen-Einheiten → nicht summieren
assert.equal(PK.rawBody([dose(4, 0, 'IE'), dose(4, 0, 'Stk.')], hgh, 0), null, 'gemischte Einheiten nicht summieren'); pass++;

// ---- 9. Monotonie/Sanity: Depot fällt streng monoton, bodyActive ≥ 0 ----
{
  let prev = Infinity;
  for (let d = 0; d <= 30; d++) {
    const dm = PK.depotMg([dose(100, 0)], dp, d * 24 * 3.6e6);
    assert.ok(dm < prev, 'depot monoton fallend'); prev = dm;
    assert.ok(PK.bodyActiveMg([dose(100, 0)], dp, d * 24 * 3.6e6) >= -1e-12, 'bodyActive ≥ 0');
  }
  pass += 2;
}

// ---- 10. state() liefert die richtige Primärgröße je Modelltyp ----
{
  const sD = PK.state([dose(250, 0)], dp, 24 * 3.6e6);
  assert.equal(sD.kind, 'depot'); assert.equal(sD.primary.label, 'depot'); pass += 2;
  assert.ok(sD.depotMg > 0 && sD.releaseMgPerDay > 0, 'depot state liefert Depotmenge + Freisetzung'); pass++;
  const sI = PK.state([dose(100, 0)], ip, 0);
  assert.equal(sI.primary.label, 'body'); approx(sI.primary.value, 100, 1e-9, 'instant primary = body');
}

// ---- 11. Modell NICHT als validiert markiert (Release-Gate) ----
assert.equal(PK.MODEL_VALIDATED, false, 'Modell muss vor Freigabe als unvalidiert markiert sein'); pass++;

console.log(`PK-Tests OK — ${pass} Zusicherungen bestanden`);
