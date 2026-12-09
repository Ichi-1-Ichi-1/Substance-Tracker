// Regressionstest: Sustanon 250 darf NIRGENDS als Instant-Wirkstoff mit Faktor 1
// gerechnet werden – weder im Kernmodell (levelAt/inSystem/showLevel) noch im
// Wochen-Export (weeklyRelease). Sichert den vom Nutzer gemeldeten Fehler ab.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.window = globalThis;
require('../substances-db.js');            // setzt window.SUBSTANCE_DB
const PK = require('../pk-model.js');
const PKX = require('../pk-export.js');
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };
const approx = (a, b, eps, m) => { assert.ok(Math.abs(a - b) <= eps, `${m}: got ${a}, want ${b}±${eps}`); pass++; };

const lookup = PKX.makeLookup();

// --- 1) Kernmodell: paramsFor('Sustanon 250') ist ein Mischpräparat, KEIN Instant/Faktor 1 ---
const p = PK.paramsFor(lookup('Sustanon 250'));
ok(p, 'paramsFor liefert Parameter für Sustanon 250');
ok(p.kind === 'composite', `kind muss 'composite' sein, ist '${p.kind}'`);
ok(!(p.kind === 'instant' && p.factor === 1), 'Sustanon darf NICHT Instant mit Faktor 1 sein');
ok(Array.isArray(p.components) && p.components.length === 4, '4 Ester-Komponenten erwartet');
for (const k of p.components) {
  ok(k.kind === 'depot', `Ester ${k.name} muss Depot sein`);
  ok(k.absH > 0, `Ester ${k.name} braucht Resorptions-HWZ`);
  ok(k.factor > 0 && k.factor < 1, `Ester ${k.name} braucht Estermassen-Faktor <1, ist ${k.factor}`);
  ok(k.active === 'Testosteron', `Ester ${k.name} Wirkstoff = Testosteron`);
}
// Decanoat (längster Ester) bestimmt die terminale HWZ → ~35 Tage im Blut.
approx(p.terminalH, 168, 1e-9, 'terminalH = längste Ester-Resorptions-HWZ (168 h)');
approx(PK.inBloodHours(p), 840, 1e-9, 'inBloodHours = 5 × 168 h');

// --- 2) Kernmodell: Zustand einer Sustanon-Dosis ist Depot-artig, nicht Instant ---
const doses = [{ amount: 250, unit: 'mg', tMs: 0 }];
const st = PK.state(doses, p, 72 * 3.6e6);
ok(st.kind === 'composite', 'state.kind composite');
ok(st.depotMg > 0, 'Depotrestmenge > 0 (Ester noch im Depot)');
ok(st.releaseMgPerDay > 0, 'aktive Freisetzung > 0');
// Instant würde bei 250 mg sofort ~250 mg im Körper zeigen; Depot deutlich weniger.
ok(st.bodyActiveMg < 50, `Depot: wenig aktiver Wirkstoff nach 72 h (${st.bodyActiveMg?.toFixed(1)} mg), nicht ~250`);

// --- 3) Export weeklyRelease: Aufteilung in 4 Ester, Wirkstoff nur Testosteron ---
const db = { version: 2, substances: [], logs: [], days: {}, settings: {} };
const base = Date.parse('2026-12-01T10:00:00');
db.logs.push({ id: 's0', subId: null, name: 'Sustanon 250', unit: 'mg', category: 'ped', amount: 250, time: new Date(base).toISOString(), site: '', note: '' });
const ex = PKX.buildExport(db, {});
const weeks = ex.weeklyRelease.actual;
ok(Array.isArray(weeks) && weeks.length > 0, 'weeklyRelease.actual ist nicht leer');

let total = 0, sawEsterKey = false;
for (const w of weeks) {
  // Es darf NIE eine einzelne Instant-Zubereitung 'Sustanon 250' auftauchen.
  ok(!('Sustanon 250' in w.byPreparation), `Woche ${w.weekStart}: kein Instant-Sammelposten 'Sustanon 250'`);
  for (const key of Object.keys(w.byPreparation)) {
    ok(key.startsWith('Sustanon 250 · Testosteron '), `Zubereitungsschlüssel ist ein Einzel-Ester: ${key}`);
    sawEsterKey = true;
  }
  // byCompound aggregiert ausschließlich auf 'Testosteron'.
  for (const m of Object.keys(w.byCompound)) ok(m === 'Testosteron', `Wirkstoff nur Testosteron, nicht ${m}`);
  total += w.byCompound.Testosteron || 0;
}
ok(sawEsterKey, 'mindestens eine Ester-Zubereitung im Export');
// Eine 250-mg-Dosis setzt über die Zeit ~176 mg Testosteron frei (Estermassen-Umrechnung).
approx(total, 176, 3, 'Gesamt freigesetztes Testosteron ≈ 176 mg je 250 mg Sustanon');

// --- 4) Synthetischer Sustanon-Testfall im Export ist maschinengeprüft ---
const sus = PKX.SYNTHETIC_TESTS().find(t => /sustanon/i.test(t.id));
if (sus) { approx(sus.expected.testosteroneMgPerMl, 176, 2, 'Sustanon-Testfall: 176 mg T/ml'); }

// --- 5) Massenerhaltung der TATSÄCHLICHEN weeklyRelease-Funktion ---
// Eine einzelne 250-mg-Dosis über ein langes Fenster (gegen vollständige Freisetzung).
// Erwartete freigesetzte Wirkstoffmasse je Ester (geschlossene Form des Depotmodells):
//   released_i = factor_i · mgEster_i · (1 − e^(−ka_i · T))   mit mgEster_i = 250 · share_i
const LN2 = Math.LN2;
const comp = PK.compositeComponents('Sustanon 250');
const doseTms = Date.parse('2026-12-01T00:00:00');
const rangeStart = '2026-12-01', rangeEnd = '2028-02-01'; // ~14 Monate → Decanoat praktisch vollständig frei
const T = (Date.parse(rangeEnd + 'T23:59:59') + 1 - doseTms) / 3.6e6; // Fensterlänge in Stunden
const expectedPerEster = {}; let expectedTotal = 0, ceiling = 0;
for (const k of comp) {
  const mgEster = 250 * k.share, ka = LN2 / k.absH;
  const full = k.factor * mgEster;                 // vollständige Ester→Wirkstoff-Umrechnung (Obergrenze)
  const rel = full * (1 - Math.exp(-ka * T));       // im endlichen Fenster freigesetzt
  expectedPerEster['Sustanon 250 · ' + k.name] = rel; expectedTotal += rel; ceiling += full;
}

const db2 = { version: 2, substances: [], logs: [
  { id: 'x', subId: null, name: 'Sustanon 250', unit: 'mg', category: 'ped', amount: 250, time: new Date(doseTms).toISOString(), site: '', note: '' },
], days: {}, settings: {} };
const ex2 = PKX.buildExport(db2, { rangeStart, rangeEnd, now: Date.parse(rangeEnd + 'T00:00:00') });
const weeks2 = ex2.weeklyRelease.actual;

// (a) Alle vier Ester werden einzeln aufsummiert — pro Ester über alle Wochen = geschlossene Form.
const perEsterSum = {};
for (const w of weeks2) for (const [key, val] of Object.entries(w.byPreparation)) perEsterSum[key] = (perEsterSum[key] || 0) + val;
for (const key of Object.keys(expectedPerEster)) {
  ok(key in perEsterSum, `Ester ${key} kommt in weeklyRelease vor`);
  approx(perEsterSum[key], expectedPerEster[key], 0.25, `Massenerhaltung Ester ${key}`);
}
ok(Object.keys(perEsterSum).length === 4, 'genau vier Ester-Zubereitungen, keine mehr/weniger');

// (b) Gesamtmasse erhalten: Summe aller Wochen = vom Export berechnete Gesamtsumme (interne Konsistenz).
let weeklySumT = 0;
for (const w of weeks2) weeklySumT += w.byCompound.Testosteron || 0;
approx(weeklySumT, ex2.activeMoietyTotals.actual.Testosteron, 0.2, 'Σ Wochen = activeMoietyTotals (keine Masse verloren)');

// (c) Physikalische Erhaltung: freigesetzter Wirkstoff ≈ eingesetzte Estermasse·Faktor (≈176 mg je 250 mg).
approx(weeklySumT, expectedTotal, 0.3, 'Σ weeklyRelease = geschlossene Form der Depotfreisetzung');
// Obergrenze = vollständige Ester→Wirkstoff-Umrechnung (176,19 mg; Deklaration „176 mg T/ml" gerundet).
approx(ceiling, 176.19, 0.05, 'Estermassen-Obergrenze = 176,19 mg Testosteron je 250 mg');
approx(expectedTotal, ceiling, 1.0, 'im langen Fenster nahezu vollständige Freisetzung (≈ Obergrenze)');
// Massenerhaltung: es wird nie mehr Wirkstoff freigesetzt als eingesetzte Estermasse·Faktor hergibt.
ok(weeklySumT <= ceiling + 0.05, `freigesetzte Masse (${weeklySumT.toFixed(2)}) überschreitet die Obergrenze (${ceiling.toFixed(2)}) nicht`);

console.log(`Sustanon-Regressionstest OK — ${pass} Zusicherungen bestanden`);
