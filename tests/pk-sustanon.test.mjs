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

console.log(`Sustanon-Regressionstest OK — ${pass} Zusicherungen bestanden`);
