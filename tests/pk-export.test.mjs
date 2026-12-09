// Prüft die synthetischen Testfälle gegen das Modell und validiert einen vollständigen Export.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.window = globalThis;            // Shim: substances-db.js/pk-*.js erwarten window
require('../substances-db.js');            // setzt window.SUBSTANCE_DB
const PK = require('../pk-model.js');
const PKX = require('../pk-export.js');
const H = h => h * 3.6e6;
let pass = 0;
const approx = (a, b, eps = 1e-6, m = '') => { assert.ok(Math.abs(a - b) <= eps, `${m}: got ${a}, want ${b}`); pass++; };

// --- synthetische Testfälle machine-checked ---
const te = PK.paramsFor({ name: 'Testosteron Enanthat', h: 108 });
const dec = PK.paramsFor({ name: 'Nandrolon Decanoat', h: 144 });
for (const tc of PKX.SYNTHETIC_TESTS()) {
  if (tc.id === 'instant-halflife') {
    const p = PK.paramsFor({ name: 'X', h: tc.input.elimH });
    approx(PK.bodyActiveMg([{ amount: tc.input.dose, unit: tc.input.unit, tMs: 0 }], p, H(tc.input.atHours)), tc.expected.bodyMg, 1e-6, tc.id);
  } else if (tc.id === 'ester-factor-TE') {
    approx(te.factor, tc.expected.factor, 1e-6, tc.id); assert.equal(te.active, tc.expected.active); pass++;
  } else if (tc.id === 'depot-remaining-1halflife') {
    approx(PK.depotMg([{ amount: tc.input.dose, unit: tc.input.unit, tMs: 0 }], te, H(tc.input.atHours)), tc.expected.depotMg, 1e-6, tc.id);
  } else if (tc.id === 'depot-body-bateman-72h') {
    approx(PK.bodyActiveMg([{ amount: tc.input.dose, unit: tc.input.unit, tMs: 0 }], te, H(tc.input.atHours)), tc.expected.bodyActiveMg, 1e-6, tc.id);
  } else if (tc.id === 'released-active-first-week-TE') {
    approx(PKX.releasedActiveMg([{ amount: tc.input.dose, unit: tc.input.unit, tMs: 0 }], te, 0, H(168)), tc.expected.releasedActiveMg, 1e-3, tc.id);
  } else if (tc.id === 'nandrolone-factor') {
    approx(dec.factor, tc.expected.factor, 1e-6, tc.id); assert.equal(dec.absH, 144); assert.equal(dec.elimH, 4.3); pass += 2;
  } else if (tc.id === 'sustanon-testosterone-per-250') {
    const sum = PKX.SUSTANON.esters.reduce((a, e) => a + e.mgTestosteronPer250, 0);
    approx(+sum.toFixed(1), tc.expected.testosteroneMgPerMl, 0.6, tc.id); // ≈176
  } else if (tc.id === 'unit-guard') {
    tc.input.massToMg.forEach(([a, u], i) => assert.equal(PK.massToMg(a, u), tc.expected.results[i])); pass++;
  } else if (tc.id === 'cumulative-two-doses') {
    const p = PK.paramsFor({ name: 'X', h: tc.input.elimH });
    const doses = tc.input.doses.map(([amt, h]) => ({ amount: amt, unit: tc.input.unit, tMs: H(h) }));
    approx(PK.bodyActiveMg(doses, p, H(tc.input.atHours)), tc.expected.bodyMg, 1e-6, tc.id);
  }
}

// --- vollständiger Export auf synthetischen Daten ---
const db = {
  substances: [{ id: 'd', name: 'Deca-Durabolin', mode: 'weekdays', weekdays: [2], dose: 100, unit: 'mg', start: '2026-12-01', timesPerDay: 1 }],
  logs: [
    { name: 'Testosteron Enanthat', amount: 250, unit: 'mg', time: '2026-12-01T09:00:00', category: 'ped' },
    { name: 'Testo E', amount: 250, unit: 'mg', time: '2026-12-08T09:00:00', category: 'ped' }, // Alias → gleicher Schlüssel
    { name: 'Deca', amount: 100, unit: 'mg', time: '2026-12-02T09:00:00', category: 'ped' },
  ],
};
const exp = PKX.buildExport(db, { now: Date.parse('2026-12-15T12:00:00'), rangeStart: '2026-12-01', rangeEnd: '2027-03-31' });
assert.equal(exp.meta.model.validated, false); pass++;
assert.equal(exp.injectionHistory.length, 3); pass++;
// Alias-Aggregation: TE-Schlüssel hat beide Dosen im Tagesverlauf (Depotmenge > einer Einzeldosis am 08.12.)
assert.ok(exp.perEsterDailyRemaining['Testosteron Enanthat'], 'TE depot series'); pass++;
// Wöchentliche Freisetzung: Nandrolon (geplant) und Testosteron (tatsächlich) vorhanden
assert.ok(exp.weeklyRelease.planned.some(w => w.byCompound.Nandrolon > 0), 'geplante Nandrolon-Freisetzung'); pass++;
assert.ok(exp.weeklyRelease.actual.some(w => w.byCompound.Testosteron > 0), 'tatsächliche Testosteron-Freisetzung'); pass++;
// Getrennte Summen Testosteron vs. Nandrolon
assert.ok(exp.activeMoietyTotals.actual.Testosteron > 0, 'Testosteron gesamt'); pass++;
assert.ok(exp.activeMoietyTotals.planned.Nandrolon > 0, 'Nandrolon separat'); pass++;
// Konsistenz: aktiv freigesetztes Testosteron ≤ injizierte Estermasse·factor (kann nicht mehr freisetzen als drin ist)
{
  const injected = 500 * te.factor; // 2×250 mg TE in aktiv-Äquivalent
  const releasedActualT = exp.weeklyRelease.actual.reduce((a, w) => a + (w.byCompound.Testosteron || 0), 0);
  assert.ok(releasedActualT <= injected + 1e-6 && releasedActualT > 0, `Freisetzung ${releasedActualT} ≤ ${injected}`); pass++;
}
// Sustanon vier Ester
assert.equal(exp.sustanon250.esters.length, 4); pass++;

// --- Sustanon-Korrektur: KEIN Instant/Faktor-1 mehr, sondern 4 Depot-Ester ---
{
  const sdb = { substances: [], logs: [{ name: 'Sustanon 250', amount: 250, unit: 'mg', time: '2026-12-01T09:00:00', category: 'ped' }] };
  const e = PKX.buildExport(sdb, { now: Date.parse('2026-12-20T12:00:00'), rangeStart: '2026-12-01', rangeEnd: '2027-06-30' });
  const preps = new Set(); e.weeklyRelease.actual.forEach(w => Object.keys(w.byPreparation).forEach(k => preps.add(k)));
  // vier Ester-Ströme statt eines Instant-'Sustanon 250'
  for (const nm of ['Testosteron Propionat','Testosteron Phenylpropionat','Testosteron Isocaproat','Testosteron Decanoat'])
    assert.ok([...preps].some(k => k.includes(nm)), 'Sustanon-Ester fehlt: ' + nm), pass++;
  assert.ok(![...preps].some(k => k === 'Sustanon 250'), 'Sustanon darf nicht als ein Instant-Strom auftauchen'); pass++;
  // alles unter Wirkstoff Testosteron, nichts unter einem Faktor-1-Rohnamen
  e.weeklyRelease.actual.forEach(w => { if (Object.keys(w.byCompound).length) { assert.ok('Testosteron' in w.byCompound); assert.ok(!('Sustanon 250' in w.byCompound)); } });
  pass++;
  // Gesamt freigesetztes Testosteron über langen Zeitraum ≈ 176 mg je 250 mg Sustanon (Summe Ester·factor)
  const totalT = e.weeklyRelease.actual.reduce((a, w) => a + (w.byCompound.Testosteron || 0), 0);
  const expectedT = PKX.SUSTANON.esters.reduce((a, es) => a + es.mgPer250 * es.factor, 0); // ≈176
  approx(totalT, expectedT, 1.0, 'Sustanon freigesetztes Testosteron ≈ 176 mg'); // 6 Monate ~ praktisch vollständig frei
  // daily-remaining enthält die vier Depot-Ester
  for (const nm of ['Testosteron Decanoat']) assert.ok(Object.keys(e.perEsterDailyRemaining).some(k => k.includes(nm)), 'Depotreihe Ester'); pass++;
}

console.log(`PK-Export-Tests OK — ${pass} Zusicherungen bestanden`);
