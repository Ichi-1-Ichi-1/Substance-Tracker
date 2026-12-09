'use strict';
/*
 * pk-model.js — Pharmakokinetik-Modell (Modellschätzung, KEINE Messung).
 *
 * WICHTIG: Alle Ergebnisse dieses Moduls sind grobe Modellschätzungen. Das Modell
 * ist NICHT fachlich/klinisch validiert (siehe PK_MODEL.validated). Siehe PK-MODELL.md
 * für Formeln, Parameter, Quellen und Grenzen.
 *
 * Modell:
 *  - Instant (orale/schnelle Wirkstoffe): 1-Kompartiment, nur Elimination.
 *       A(t) = Σ dose·F · e^(−ke·τ),  ke = ln2/elimH
 *  - Depot (Ester-Injektionen): Flip-Flop-Kinetik (Resorption ist geschwindigkeits-
 *    bestimmend). Getrennt modelliert:
 *       Depotrestmenge (Ester):   D(t) = Σ dose·e^(−ka·τ),              ka = ln2/absH
 *       Freisetzungsrate (aktiv): R(t) = ka·D(t)·factor                (Masse aktiv / Zeit)
 *       Aktive Menge im Körper:   A(t) = Σ dose·F·factor · ka/(ka−ke)·(e^(−ke·τ) − e^(−ka·τ))   (Bateman)
 *    factor = Molmasse(Wirkstoff)/Molmasse(Ester)  (Estermassen-Umrechnung)
 *  τ = (t − Einnahmezeit) in Stunden, nur τ ≥ 0.
 *
 * Aggregation erfolgt über einen stabilen Wirkstoff-Schlüssel (kanonischer Lexikonname),
 * NICHT über den rohen Anzeigenamen. Einheiten werden nie über Klassen (Masse vs. IE)
 * hinweg summiert.
 */
(function () {
  const root = typeof window !== 'undefined' ? window : globalThis;
  const LN2 = Math.LN2;

  // Molmassen (g/mol) der Wirkstoffe und Ester. Quelle: PubChem.
  const MW = {
    Testosteron: 288.42, Nandrolon: 274.40, Trenbolon: 270.37, Drostanolon: 304.51,
    Boldenon: 286.41, Methenolon: 304.47,
  };

  // Präparatespezifische Parameter (Overlay über substances-db.js, per kanonischem Namen).
  //  absH   = Resorptions-/Depot-Freisetzungs-Halbwertszeit [h] (geschwindigkeitsbestimmend)
  //  elimH  = Eliminations-HWZ des freien Wirkstoffs [h]
  //  active = Wirkstoff (für Estermassen-Umrechnung), mwEster = Molmasse des Esters [g/mol]
  //  F      = Bioverfügbarkeit (Default 1)
  //  source = Quelle der HWZ-Werte
  //  sourced= true, wenn offizielle/etablierte Quelle hinterlegt ist
  // Hinweis: "sourced" heißt NICHT, dass das Modell klinisch validiert ist (siehe `validated`).
  const OVERLAY = {
    'Testosteron Enanthat':  { kind: 'depot', absH: 108, elimH: 2,   active: 'Testosteron', mwEster: 400.59, sourced: true,
      source: 'Nieschlag/Behre, PK der Testosteronester; StatPearls NBK534853 (Resorption ~4,5 d; freies T: Elimination Minuten–~2 h)' },
    'Testosteron Cypionat':  { kind: 'depot', absH: 168, elimH: 2,   active: 'Testosteron', mwEster: 412.61, sourced: true,
      source: 'StatPearls NBK534853 (~8 d); Wikipedia PK Testosteronester' },
    'Testosteron Propionat': { kind: 'depot', absH: 20,  elimH: 2,   active: 'Testosteron', mwEster: 344.49, sourced: true,
      source: 'Wikipedia PK Testosteronester (~0,8 d)' },
    'Testosteron Undecanoat':{ kind: 'depot', absH: 814, elimH: 2,   active: 'Testosteron', mwEster: 456.70, sourced: true,
      source: 'Nebido (Rizinusöl) terminale HWZ ~33,9 d (Behre/Nieschlag 1999; DrugBank DB13946). Hinweis: ältere Teesamenöl-Formulierung ~20,9 d. SmPC Abschnitt 5.2 beim Validierungs-Gate final gegenprüfen.' },
    'Nandrolon Decanoat':    { kind: 'depot', absH: 144, elimH: 4.3, active: 'Nandrolon',   mwEster: 428.65, sourced: true,
      source: 'Wijnand et al. 1985; Deca-Durabolin SmPC (HPRA): Freisetzung ~6 d, Nandrolon-Elimination ~4,3 h' },
    'Nandrolon Phenylpropionat':{ kind: 'depot', absH: 60, elimH: 4.3, active: 'Nandrolon', mwEster: 406.56, sourced: false,
      source: 'Richtwert; keine offizielle Human-PK (Analogie zu Nandrolon Decanoat)' },
    'Trenbolon Acetat':      { kind: 'depot', absH: 36,  elimH: 3,   active: 'Trenbolon',   mwEster: 312.40, sourced: false,
      source: 'Richtwert; keine offizielle Human-PK' },
    'Trenbolon Enanthat':    { kind: 'depot', absH: 120, elimH: 3,   active: 'Trenbolon',   mwEster: 382.54, sourced: false,
      source: 'Richtwert; keine offizielle Human-PK' },
    'Trenbolon Hexahydrobenzylcarbonat':{ kind: 'depot', absH: 192, elimH: 3, active: 'Trenbolon', mwEster: 396.56, sourced: false,
      source: 'Richtwert; keine offizielle Human-PK' },
    'Drostanolon Propionat': { kind: 'depot', absH: 48,  elimH: 3,   active: 'Drostanolon', mwEster: 360.54, sourced: false,
      source: 'Richtwert; keine offizielle Human-PK' },
    'Drostanolon Enanthat':  { kind: 'depot', absH: 120, elimH: 3,   active: 'Drostanolon', mwEster: 416.64, sourced: false,
      source: 'Richtwert; keine offizielle Human-PK' },
    'Boldenon Undecylenat':  { kind: 'depot', absH: 336, elimH: 3,   active: 'Boldenon',    mwEster: 452.67, sourced: false,
      source: 'Richtwert; keine offizielle Human-PK' },
    'Methenolon Enanthat':   { kind: 'depot', absH: 240, elimH: 3,   active: 'Methenolon',  mwEster: 416.64, sourced: false,
      source: 'Richtwert; keine offizielle Human-PK' },
  };

  // Mischpräparate (mehrere Ester in einer Ampulle). Jede Dosis des Präparats wird
  // anteilig auf die Ester aufgeteilt und JEDER Ester mit seiner EIGENEN Depot-Kinetik
  // gerechnet. So wird z. B. Sustanon NIE als Instant-Wirkstoff mit Faktor 1 behandelt.
  //  mgPerMl        = Estermasse je ml des Präparats
  //  labelMgPerMl   = deklarierte Gesamt-Estermasse je ml (Summe der Ester)
  //  absH je Ester  = Resorptions-HWZ (Richtwert, keine offizielle Einzel-Ester-PK)
  const COMPOSITES = {
    'Sustanon 250': {
      active: 'Testosteron', labelMgPerMl: 250, elimH: 2, sourced: false,
      source: 'Sustanon 250 SmPC (medicines.org.uk/emc/product/5373; medsafe.govt.nz) — 30/60/60/100 mg/ml, 176 mg Testosteron/ml. Einzel-Ester-Resorptions-HWZ: Richtwerte, keine offizielle Einzel-Ester-PK.',
      esters: [
        { name: 'Testosteron Propionat',       mgPerMl: 30,  absH: 20,  mwEster: 344.49 },
        { name: 'Testosteron Phenylpropionat', mgPerMl: 60,  absH: 40,  mwEster: 420.57 },
        { name: 'Testosteron Isocaproat',      mgPerMl: 60,  absH: 96,  mwEster: 386.57 },
        { name: 'Testosteron Decanoat',        mgPerMl: 100, absH: 168, mwEster: 442.66 },
      ],
    },
  };

  // Globaler Status: Wurde das PK-Modell fachlich geprüft? Vor Veröffentlichung Pflicht.
  const MODEL_VALIDATED = false;

  // Depot-Parameter je Ester eines Mischpräparats (mit Estermassen-Faktor und Dosisanteil).
  function compositeComponents(name) {
    const c = COMPOSITES[name];
    if (!c) return null;
    const mwActive = MW[c.active];
    return c.esters.map(e => ({
      name: e.name, kind: 'depot', absH: e.absH, elimH: c.elimH, F: 1,
      active: c.active, mwActive, mwEster: e.mwEster,
      factor: mwActive && e.mwEster ? mwActive / e.mwEster : 1,
      share: e.mgPerMl / c.labelMgPerMl,
      source: c.source, sourced: !!c.sourced, validated: MODEL_VALIDATED, estimated: !c.sourced,
      terminalH: e.absH,
    }));
  }

  // Zusammengesetzte Parameter eines Mischpräparats (kind:'composite', trägt die Ester-Streams).
  function compositeParams(name) {
    const c = COMPOSITES[name];
    if (!c) return null;
    const components = compositeComponents(name);
    return {
      name, kind: 'composite', components, active: c.active, labelMgPerMl: c.labelMgPerMl,
      F: 1, factor: 1, mwActive: MW[c.active], mwEster: null, absH: null, elimH: c.elimH,
      source: c.source, sourced: !!c.sourced, validated: MODEL_VALIDATED, estimated: !c.sourced,
      terminalH: Math.max(...components.map(k => k.terminalH)),
    };
  }

  // Dosen eines Mischpräparats anteilig auf einen Ester skalieren.
  const scaleDoses = (doses, share) => doses.map(d => ({ amount: d.amount == null ? null : d.amount * share, unit: d.unit, tMs: d.tMs }));
  // Summe einer Depot-Kennzahl über alle Ester eines Mischpräparats.
  function compositeSum(doses, p, tMs, fn) {
    let v = 0, any = false;
    for (const k of p.components) {
      const r = fn(scaleDoses(doses, k.share), k, tMs);
      if (r != null) { v += r; any = true; }
    }
    return any ? v : null;
  }

  // mg-Normalisierung; nur Massen-Einheiten. Gibt null für IE/ml/Stück etc. zurück (nie mischen).
  function massToMg(amount, unit) {
    if (amount == null) return null;
    const u = String(unit || '').toLowerCase();
    if (u === 'mg') return amount;
    if (u === 'mcg' || u === 'µg' || u === 'ug') return amount / 1000;
    if (u === 'g') return amount * 1000;
    return null; // IE, ml, Tabl., Stk., Zug, Einheit … → keine Massenumrechnung
  }

  // Parameter für einen Lexikoneintrag auflösen. `entry` = { name, h } aus substances-db.js.
  // Fallback ohne Overlay: Instant-Modell mit elimH = h (= bisheriges Verhalten).
  function paramsFor(entry) {
    if (!entry) return null;
    if (COMPOSITES[entry.name]) return compositeParams(entry.name); // Mischpräparat → NIE Instant/Faktor 1
    const o = OVERLAY[entry.name];
    if (o) {
      const mwActive = MW[o.active];
      const factor = mwActive && o.mwEster ? mwActive / o.mwEster : 1;
      return {
        name: entry.name, kind: o.kind, absH: o.absH, elimH: o.elimH, F: o.F ?? 1,
        active: o.active, mwActive, mwEster: o.mwEster, factor,
        source: o.source, sourced: !!o.sourced, validated: MODEL_VALIDATED, estimated: !o.sourced,
        terminalH: o.kind === 'depot' ? o.absH : o.elimH,
      };
    }
    if (!entry.h) return null; // keine HWZ → keine PK
    return {
      name: entry.name, kind: 'instant', absH: null, elimH: entry.h, F: 1,
      active: null, mwActive: null, mwEster: null, factor: 1,
      source: 'Richtwert aus substances-db.js; keine präparatespezifische Quelle', sourced: false,
      validated: MODEL_VALIDATED, estimated: true, terminalH: entry.h,
    };
  }

  // Dosisliste → nur Massendosen (mg). doses: [{ amount, unit, tMs }]
  const massDoses = doses => doses.map(d => ({ mg: massToMg(d.amount, d.unit), tMs: d.tMs }))
    .filter(d => d.mg != null);
  // Nicht-Massen-Dosen (IE etc.) als Rohwert, nur wenn alle dieselbe Einheit haben.
  function rawDoses(doses) {
    const ds = doses.filter(d => d.amount != null && massToMg(d.amount, d.unit) == null);
    if (!ds.length) return null;
    const unit = ds[0].unit;
    if (ds.some(d => d.unit !== unit)) return null; // gemischte Nicht-Massen-Einheiten → nicht summieren
    return { unit, doses: ds };
  }

  // Depotrestmenge (Estermasse, mg) zum Zeitpunkt tMs.
  function depotMg(doses, p, tMs) {
    if (!p) return null;
    if (p.kind === 'composite') return compositeSum(doses, p, tMs, depotMg);
    if (p.kind !== 'depot') return null;
    const ka = LN2 / p.absH;
    let v = 0, any = false;
    for (const d of massDoses(doses)) {
      const tau = (tMs - d.tMs) / 3.6e6; if (tau < 0) continue;
      v += d.mg * Math.exp(-ka * tau); any = true;
    }
    return any ? v : null;
  }

  // Freisetzungsrate aktiver Wirkstoff (mg/Tag) = ka·Depot·factor.
  function releaseMgPerDay(doses, p, tMs) {
    if (p && p.kind === 'composite') return compositeSum(doses, p, tMs, releaseMgPerDay);
    const d = depotMg(doses, p, tMs);
    if (d == null) return null;
    return (LN2 / p.absH) * d * p.factor * 24;
  }

  // Aktive Wirkstoffmenge im Körper (mg, als Wirkstoff) zum Zeitpunkt tMs.
  function bodyActiveMg(doses, p, tMs) {
    if (!p) return null;
    if (p.kind === 'composite') return compositeSum(doses, p, tMs, bodyActiveMg);
    const ds = massDoses(doses);
    if (!ds.length) return null;
    const ke = LN2 / p.elimH;
    let v = 0, any = false;
    if (p.kind === 'depot') {
      const ka = LN2 / p.absH;
      for (const d of ds) {
        const tau = (tMs - d.tMs) / 3.6e6; if (tau < 0) continue;
        const dose = d.mg * p.F * p.factor;
        if (Math.abs(ka - ke) < 1e-9) v += dose * ka * tau * Math.exp(-ka * tau);
        else v += dose * (ka / (ka - ke)) * (Math.exp(-ke * tau) - Math.exp(-ka * tau));
        any = true;
      }
    } else {
      for (const d of ds) {
        const tau = (tMs - d.tMs) / 3.6e6; if (tau < 0) continue;
        v += d.mg * p.F * p.factor * Math.exp(-ke * tau); any = true;
      }
    }
    return any ? v : null;
  }

  // Rohwert-Elimination für Nicht-Massen-Einheiten (z. B. HGH in IE): Instant 1-Kompartiment.
  function rawBody(doses, p, tMs) {
    const r = rawDoses(doses);
    if (!r || !p) return null;
    const ke = LN2 / p.elimH;
    let v = 0, any = false;
    for (const d of r.doses) {
      const tau = (tMs - d.tMs) / 3.6e6; if (tau < 0) continue;
      v += d.amount * Math.exp(-ke * tau); any = true;
    }
    return any ? { value: v, unit: r.unit } : null;
  }

  // Vollständiger Zustand zum Zeitpunkt t. Liefert die anzuzeigende Größe je nach Modelltyp.
  function state(doses, p, tMs) {
    if (!p) return null;
    const out = { p, kind: p.kind, terminalH: p.terminalH };
    if (p.kind === 'depot' || p.kind === 'composite') {
      out.depotMg = depotMg(doses, p, tMs);
      out.releaseMgPerDay = releaseMgPerDay(doses, p, tMs);
      out.bodyActiveMg = bodyActiveMg(doses, p, tMs);
      out.primary = out.depotMg == null ? null : { value: out.depotMg, unit: 'mg', label: 'depot' };
    } else {
      const b = bodyActiveMg(doses, p, tMs);
      if (b != null) out.primary = { value: b, unit: 'mg', label: 'body' };
      else out.primary = rawBody(doses, p, tMs) ? { ...rawBody(doses, p, tMs), label: 'body' } : null;
      out.bodyActiveMg = b;
    }
    return out;
  }

  const PK = {
    MODEL_VALIDATED, OVERLAY, COMPOSITES, MW, LN2,
    massToMg, paramsFor, compositeComponents, compositeParams, depotMg, releaseMgPerDay, bodyActiveMg, rawBody, state,
    // Dauer bis ~97 % eliminiert bzw. aus dem Depot frei (5× geschwindigkeitsbestimmende HWZ).
    inBloodHours: p => p && p.terminalH ? p.terminalH * 5 : null,
  };
  root.PK = PK;
  if (typeof module !== 'undefined' && module.exports) module.exports = PK;
})();
