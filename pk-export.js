'use strict';
/*
 * pk-export.js — baut den erweiterten PK-Analyse-JSON-Export.
 * Läuft in der App (window.PK, window.SUBSTANCE_DB) und in Node (require).
 * ALLE berechneten Werte sind Modellschätzungen (siehe PK-MODELL.md), nicht klinisch validiert.
 */
(function () {
  const root = typeof window !== 'undefined' ? window : globalThis;
  const PK = root.PK || (typeof require !== 'undefined' ? require('./pk-model.js') : null);
  const LN2 = Math.LN2;

  // Sustanon-250-Zusammensetzung (UK SmPC medicines.org.uk/emc/product/5373; NZ-Datenblatt).
  // 250 mg Ester/ml = 176 mg Testosteron/ml. absH je Ester sind Richtwerte (keine offizielle Einzel-PK).
  const MW_T = 288.42;
  const SUSTANON = {
    labelMgPerMl: 250, testosteronePerMl: 176,
    source: 'Sustanon 250 SmPC (medicines.org.uk/emc/product/5373); NZ-Datenblatt (medsafe.govt.nz) — 30/60/60/100 mg/ml, 176 mg Testosteron/ml',
    esters: [
      { name: 'Testosteron Propionat',        mgPer250: 30,  absH: 20,  mwEster: 344.49 },
      { name: 'Testosteron Phenylpropionat',  mgPer250: 60,  absH: 40,  mwEster: 420.57 },
      { name: 'Testosteron Isocaproat',       mgPer250: 60,  absH: 96,  mwEster: 386.57 },
      { name: 'Testosteron Decanoat',         mgPer250: 100, absH: 168, mwEster: 442.66 },
    ].map(e => ({ ...e, factor: MW_T / e.mwEster, mgTestosteronPer250: +(e.mgPer250 * MW_T / e.mwEster).toFixed(2), absH_note: 'Richtwert, keine offizielle Einzel-Ester-PK' })),
  };

  // Lexikon-Auflösung (eigenständig, damit in Node nutzbar).
  const normName = t => String(t || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9äöüß+.-]+/g, ' ').trim();
  function buildLex() {
    const db = root.SUBSTANCE_DB || [];
    const lex = db.map(([name, cat, h, range, aliases, note]) => ({ name, cat, h, range, aliases: aliases || [], note }));
    const keys = new Map();
    for (const e of lex) for (const k of [e.name, ...e.aliases]) { const n = normName(k); if (n && !keys.has(n)) keys.set(n, e); }
    return { lex, keys };
  }
  function makeLookup() {
    const { keys } = buildLex();
    return name => {
      const n = normName(name);
      let hit = keys.get(n) || null;
      if (!hit && n) { let best = 0; for (const [k, e] of keys) if (k.length >= 3 && k.length > best && (' ' + n + ' ').includes(' ' + k + ' ')) { hit = e; best = k.length; } }
      return hit;
    };
  }

  const canonical = (lookup, name) => { const e = lookup(name); return e ? e.name : name; };
  // Wirkstoff (aktive Molekülgruppe) einer Zubereitung bestimmen.
  function activeMoiety(p, name) {
    if (p && p.active) return p.active;
    const n = (name || '').toLowerCase();
    if (n.includes('testosteron') || n.includes('testosterone') || n.includes('sustanon')) return 'Testosteron';
    if (n.includes('nandrolon')) return 'Nandrolon';
    if (n.includes('trenbolon')) return 'Trenbolon';
    if (n.includes('boldenon')) return 'Boldenon';
    if (n.includes('drostanolon')) return 'Drostanolon';
    if (n.includes('methenolon')) return 'Methenolon';
    return name;
  }

  // Zusammengesetzte Präparate: in Einzel-Ester mit individuellen Depot-Parametern aufspalten.
  const COMPOSITES = { 'Sustanon 250': SUSTANON };
  function sustanonEsterParams(e) {
    return { name: 'Sustanon 250 · ' + e.name, kind: 'depot', absH: e.absH, elimH: 2, F: 1,
      active: 'Testosteron', mwActive: MW_T, mwEster: e.mwEster, factor: e.factor, terminalH: e.absH,
      source: SUSTANON.source + ' — absH je Ester: Richtwert (keine offizielle Einzel-PK)', sourced: false, estimated: true };
  }
  // Eine Dosis -> ein oder mehrere Modell-Ströme ({ key, params, dose }).
  function streamsForDose(lookup, name, amount, unit, tMs) {
    const canon = canonical(lookup, name), comp = COMPOSITES[canon];
    if (comp) return comp.esters.map(e => ({ key: 'Sustanon 250 · ' + e.name, params: sustanonEsterParams(e),
      dose: { amount: amount * e.mgPer250 / comp.labelMgPerMl, unit, tMs } }));
    return [{ key: canon, params: PK.paramsFor(lookup(name)), dose: { amount, unit, tMs } }];
  }

  // Aktiv freigesetzte Wirkstoffmasse (mg) im Intervall [t0,t1] — exakt aus dem Depot-/Instant-Modell.
  function releasedActiveMg(doses, p, t0, t1) {
    let v = 0;
    if (p.kind === 'depot') {
      const ka = LN2 / p.absH;
      for (const d of doses) { const mg = PK.massToMg(d.amount, d.unit); if (mg == null || d.tMs > t1) continue;
        const a = Math.max(0, (t0 - d.tMs) / 3.6e6), b = Math.max(0, (t1 - d.tMs) / 3.6e6);
        v += p.factor * mg * (Math.exp(-ka * a) - Math.exp(-ka * b)); }
    } else {
      for (const d of doses) { const mg = PK.massToMg(d.amount, d.unit); if (mg == null) continue;
        if (d.tMs > t0 && d.tMs <= t1) v += p.factor * mg; }
    }
    return v;
  }

  // Plan-Einnahmen über [fromMs,toMs] projizieren (geplante Injektionen), Uhrzeit 09:00 lokal.
  const DAY = 86400000;
  function expandPlan(sub, fromMs, toMs) {
    const out = [];
    const startK = sub.start || new Date(fromMs).toISOString().slice(0, 10);
    const dayNum = k => Math.round((Date.parse(k + 'T00:00:00') ) / DAY);
    for (let ms = fromMs - fromMs % DAY; ms <= toMs; ms += DAY) {
      const date = new Date(ms); const k = date.toISOString().slice(0, 10);
      if (sub.start && k < sub.start) continue;
      if (sub.end && k > sub.end) continue;
      let due = false;
      if (sub.mode === 'weekdays') due = (sub.weekdays || []).includes(date.getUTCDay());
      else if (sub.mode === 'dates') due = (sub.dates || []).includes(k);
      else if (sub.mode === 'interval') { const diff = dayNum(k) - dayNum(sub.start || k), iv = sub.interval || 1;
        due = Number.isInteger(iv) ? (diff % iv === 0 && diff >= 0) : (Math.round(Math.round(diff / iv) * iv) === diff && diff >= 0); }
      if (!due) continue;
      for (let i = 0; i < (sub.timesPerDay || 1); i++) out.push({ amount: sub.dose, unit: sub.unit, tMs: ms + 9 * 3.6e6 });
    }
    return out;
  }

  // ISO-Montag der Woche zu ms.
  function weekStartMs(ms) { const d = new Date(ms); const day = (d.getUTCDay() + 6) % 7; return (ms - ms % DAY) - day * DAY; }

  function buildExport(db, opts = {}) {
    const lookup = makeLookup();
    const now = opts.now ?? Date.now();
    const rangeStart = opts.rangeStart ?? '2026-12-01';
    const rangeEnd = opts.rangeEnd ?? '2027-03-31';
    const t0 = Date.parse(rangeStart + 'T00:00:00');
    const t1 = Date.parse(rangeEnd + 'T23:59:59');
    const logs = (db.logs || []).filter(l => l.amount != null).slice().sort((a, b) => a.time.localeCompare(b.time));

    // Alle Wirkstoffe mit HWZ + Quellen + Ester-Faktoren.
    const { lex } = buildLex();
    const substances = lex.map(e => { const p = PK.paramsFor(e); if (!p) return null;
      return { name: e.name, category: e.cat, range: e.range, modelType: p.kind, absH: p.absH, elimH: p.elimH,
        terminalH: p.terminalH, inBloodHours: PK.inBloodHours(p), factor: +p.factor.toFixed(6),
        activeMoiety: p.active, mwActive: p.mwActive, mwEster: p.mwEster, source: p.source, officiallySourced: p.sourced,
        estimated: !!p.estimated, parameterStatus: p.sourced ? 'belegt (Quelle hinterlegt)' : 'unvalidierte Modellschätzung' };
    }).filter(Boolean);

    // Injektionshistorie (tatsächlich protokolliert).
    const injectionHistory = logs.map(l => ({ date: l.time.slice(0, 10), time: l.time.slice(11, 16), datetimeLocal: l.time,
      name: l.name, canonicalKey: canonical(lookup, l.name), amount: l.amount, unit: l.unit,
      amountMg: PK.massToMg(l.amount, l.unit), category: l.category }));

    // Dosen je Wirkstoff-Schlüssel (tatsächlich + geplant getrennt); Composites in Ester aufgespalten.
    const actualByKey = {}, planByKey = {}, keyMeta = {};
    const addDose = (target, name, amount, unit, tMs) => { for (const st of streamsForDose(lookup, name, amount, unit, tMs)) {
      if (!st.params) continue; (target[st.key] ||= []).push(st.dose); keyMeta[st.key] = st.params; } };
    for (const l of logs) addDose(actualByKey, l.name, l.amount, l.unit, Date.parse(l.time));
    for (const sub of (db.substances || [])) { if (sub.mode === 'asneeded') continue;
      for (const ev of expandPlan(sub, t0, t1)) addDose(planByKey, sub.name, ev.amount, ev.unit, ev.tMs); }

    // Tägliche Depot-Restmenge je Ester (Depot-Zubereitungen) über den Zeitraum — tatsächlich.
    const perEsterDaily = {};
    for (const [key, doses] of Object.entries(actualByKey)) { const p = keyMeta[key]; if (!p || p.kind !== 'depot') continue;
      const arr = []; for (let ms = t0; ms <= t1; ms += DAY) { const d = PK.depotMg(doses, p, ms);
        arr.push({ date: new Date(ms).toISOString().slice(0, 10), depotMgEster: d == null ? null : +d.toFixed(2),
          releaseMgPerDayActive: +(PK.releaseMgPerDay(doses, p, ms) || 0).toFixed(3) }); }
      perEsterDaily[key] = arr; }

    // Wöchentliche Wirkstofffreisetzung (aktiv) im Zeitraum — getrennt actual/planned, je Zubereitung + je Wirkstoff.
    function weekly(byKey) {
      const weeks = [];
      for (let ws = weekStartMs(t0); ws <= t1; ws += 7 * DAY) { const we = ws + 7 * DAY;
        const byPreparation = {}, byCompound = {};
        for (const [key, doses] of Object.entries(byKey)) { const p = keyMeta[key]; if (!p) continue;
          const rel = releasedActiveMg(doses, p, ws, Math.min(we, t1 + 1)); if (rel <= 1e-9) continue;
          byPreparation[key] = +rel.toFixed(2); const m = activeMoiety(p, key); byCompound[m] = +((byCompound[m] || 0) + rel).toFixed(2); }
        weeks.push({ weekStart: new Date(ws).toISOString().slice(0, 10), weekEnd: new Date(we - DAY).toISOString().slice(0, 10), byCompound, byPreparation });
      }
      return weeks;
    }
    const weeklyRelease = { rangeStart, rangeEnd, unit: 'mg aktiver Wirkstoff / Woche',
      actual: weekly(actualByKey), planned: weekly(planByKey) };

    // Summen aktiver Wirkstoff im Zeitraum: Testosteron gesamt vs. Nandrolon separat.
    function totals(byKey) { const sum = {}; for (const [key, doses] of Object.entries(byKey)) { const p = keyMeta[key]; if (!p) continue;
      const rel = releasedActiveMg(doses, p, t0, t1 + 1); const m = activeMoiety(p, key); sum[m] = +((sum[m] || 0) + rel).toFixed(2); } return sum; }
    const activeMoietyTotals = { rangeStart, rangeEnd, actual: totals(actualByKey), planned: totals(planByKey) };

    return {
      meta: {
        generatedAt: new Date(now).toISOString(),
        app: 'Substance Tracker', appCommit: opts.appCommit || null,
        model: { validated: PK.MODEL_VALIDATED,
          description: 'Instant = 1-Kompartiment-Elimination; Depot = Flip-Flop (Resorption geschwindigkeitsbestimmend), getrennt: Depotrestmenge, Freisetzungsrate, aktive Körpermenge (Bateman).',
          formulas: {
            instant_body: 'A(t) = Σ dose·F·e^(−ke·τ), ke=ln2/elimH',
            depot_remaining: 'D(t) = Σ dose·e^(−ka·τ), ka=ln2/absH  (Estermasse)',
            depot_release_rate: 'R(t) = ka·D(t)·factor  (aktiver Wirkstoff/Zeit)',
            depot_body_active: 'A(t) = Σ dose·F·factor·ka/(ka−ke)·(e^(−ke·τ)−e^(−ka·τ))  (Bateman)',
            released_active_interval: 'ΔA[t0,t1] = Σ factor·dose·(e^(−ka·max(0,t0−ti)) − e^(−ka·max(0,t1−ti)))',
            ester_factor: 'factor = Molmasse(Wirkstoff)/Molmasse(Ester)',
            in_blood_window: '5 · terminalH  (terminalH = absH bei Depot, sonst elimH)',
            tau: 'τ = (t − Einnahmezeit) in Stunden, nur τ ≥ 0',
          },
        },
        disclaimer: 'Alle PK-Werte sind grobe Modellschätzungen, keine Messwerte. Nicht klinisch validiert. Keine medizinische Beratung.',
        timezoneNote: 'Zeitstempel in UTC (ISO 8601); Plan-Projektion um 09:00.',
      },
      substances,
      sustanon250: SUSTANON,
      injectionHistory,
      perEsterDailyRemaining: perEsterDaily,
      weeklyRelease,
      activeMoietyTotals,
      testCases: SYNTHETIC_TESTS(),
      sourceCode: opts.sourceCode || { note: 'Quellcode separat beigefügt: pk-model.js, pk-export.js' },
    };
  }

  // Synthetische Testfälle mit definierten Eingaben und (analytisch berechneten) Erwartungswerten.
  function SYNTHETIC_TESTS() {
    const te = PK.paramsFor({ name: 'Testosteron Enanthat', h: 108 });
    const dec = PK.paramsFor({ name: 'Nandrolon Decanoat', h: 144 });
    const ip = PK.paramsFor({ name: 'X', h: 24 });
    const ka = LN2 / te.absH, keT = LN2 / te.elimH;
    const bate = (dose, tau) => dose * te.F * te.factor * (ka / (ka - keT)) * (Math.exp(-keT * tau) - Math.exp(-ka * tau));
    return [
      { id: 'instant-halflife', input: { model: 'instant', elimH: 24, dose: 100, unit: 'mg', atHours: 24 },
        expected: { bodyMg: 50 }, note: 'e^(−ln2)=0,5' },
      { id: 'ester-factor-TE', input: { prep: 'Testosteron Enanthat' },
        expected: { factor: +(288.42 / 400.59).toFixed(6), active: 'Testosteron' } },
      { id: 'depot-remaining-1halflife', input: { prep: 'Testosteron Enanthat', dose: 250, unit: 'mg', atHours: 108 },
        expected: { depotMg: 125 }, note: 'absH=108 → halbe Estermasse' },
      { id: 'depot-body-bateman-72h', input: { prep: 'Testosteron Enanthat', dose: 250, unit: 'mg', atHours: 72 },
        expected: { bodyActiveMg: +bate(250, 72).toFixed(6) } },
      { id: 'released-active-first-week-TE', input: { prep: 'Testosteron Enanthat', dose: 250, unit: 'mg', intervalDays: [0, 7] },
        expected: { releasedActiveMg: +(te.factor * 250 * (1 - Math.exp(-ka * 168))).toFixed(4) },
        note: 'frei = factor·dose·(1−e^(−ka·168h))' },
      { id: 'nandrolone-factor', input: { prep: 'Nandrolon Decanoat' },
        expected: { factor: +(274.40 / 428.65).toFixed(6), absH: 144, elimH: 4.3, active: 'Nandrolon' } },
      { id: 'sustanon-testosterone-per-250', input: { preparation: 'Sustanon 250', perMl: true },
        expected: { testosteroneMgPerMl: +SUSTANON.esters.reduce((a, e) => a + e.mgTestosteronPer250, 0).toFixed(1) },
        note: 'Summe freier Testosteron-Anteile ≈ 176 mg/ml (Label 250 mg Ester/ml)' },
      { id: 'unit-guard', input: { massToMg: [[1, 'g'], [500, 'mcg'], [3, 'IE']] },
        expected: { results: [1000, 0.5, null] }, note: 'IE ist keine Masse' },
      { id: 'cumulative-two-doses', input: { model: 'instant', elimH: 24, doses: [[100, 0], [100, 24]], unit: 'mg', atHours: 24 },
        expected: { bodyMg: 150 } },
    ];
  }

  const API = { buildExport, SUSTANON, releasedActiveMg, expandPlan, makeLookup, activeMoiety, SYNTHETIC_TESTS };
  root.PKExport = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
