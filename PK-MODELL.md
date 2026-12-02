# Pharmakokinetik-Modell – Formeln, Parameter, Quellen, Grenzen

Modul: `pk-model.js` · Tests: `tests/pk.test.mjs` (`node tests/pk.test.mjs`) · Anbindung: `app.js`

> **Alle Ausgaben sind Modellschätzungen, keine Messwerte.** Das Modell ist **nicht**
> klinisch/fachlich validiert (`PK.MODEL_VALIDATED === false`). Vor einer Veröffentlichung
> ist eine fachliche Prüfung Pflicht (siehe Abschnitt „Release-Gate“).

## 1. Modelltypen

**Direkt / Instant** (orale Wirkstoffe, die meisten Medikamente, Supplements, Freizeitsubstanzen):
Ein-Kompartiment-Modell mit reiner Elimination erster Ordnung.

    A(t) = Σᵢ doseᵢ · F · e^(−ke·τᵢ)        ke = ln2 / elimH,  τᵢ = (t − tᵢ) ≥ 0

**Depot** (Ester-Injektionen): Flip-Flop-Kinetik – die Resorption aus dem Öldepot ist
geschwindigkeitsbestimmend (langsamer als die Elimination des freigesetzten Wirkstoffs).
Drei getrennte Größen:

| Größe | Formel | Bedeutung |
|---|---|---|
| Depotrestmenge (Ester) | `D(t) = Σᵢ doseᵢ · e^(−ka·τᵢ)` | noch nicht freigesetzte **Estermasse** |
| Freisetzungsrate (aktiv) | `R(t) = ka · D(t) · factor` | **Wirkstoffmasse** pro Zeit |
| Aktive Menge im Körper | `A(t) = Σᵢ doseᵢ · F · factor · ka/(ka−ke) · (e^(−ke·τᵢ) − e^(−ka·τᵢ))` | Bateman-Funktion |

mit `ka = ln2 / absH` (Resorption), `ke = ln2 / elimH` (Elimination),
`factor = Molmasse(Wirkstoff) / Molmasse(Ester)` (**Estermassen-Umrechnung**).
Grenzfall `ka ≈ ke`: `A(t) = dose·F·factor · ka·τ · e^(−ka·τ)` (Code-Guard, Toleranz 1e-9).

## 2. Abgeleitete Größen

- **„Im Blut / Im System“-Fenster** = `5 · terminalH`. `terminalH` = `absH` (Depot, da
  resorptionslimitiert) bzw. `elimH` (Direkt). Das sind die ~97 %-Grenze (5 Halbwertszeiten).
- **„days left“** (`inSystem`, app.js): pro Wirkstoff letzte Einnahme ≤ t; Rest =
  `5·terminalH − (t − t_letzte)` in Stunden. Nutzer-Override (`activeDays`, in Tagen) hat Vorrang.
- **Wochen-/Tagesfreisetzung im Plan** (`weeklyDose`, app.js): reine **Plan-Hochrechnung**
  (`dose · 7 / interval` bzw. `dose · Anzahl_Wochentage`), unabhängig vom PK-Modell; in der
  App als „(geplant)“ gekennzeichnet. Davon getrennt: **protokollierte** Einnahmen (`db.logs`)
  und **geschätzte Freisetzung** `R(t)` (nur im Detaildialog).

## 3. Trennung der Datenquellen (bewusst getrennt gehalten)

1. **Geplante Dosierung** – aus `db.substances` (Plan): `weeklyDose`, Label „(geplant)“.
2. **Protokollierte Dosierung** – aus `db.logs`: Grundlage **aller** PK-Rechnungen.
3. **Geschätzte Wirkstofffreisetzung** – `R(t)`/`A(t)`/`D(t)`: Modellergebnis, Label „geschätzt“.

## 4. Aggregation & Einheiten

- Aggregation über **stabilen Wirkstoff-Schlüssel** = kanonischer Lexikonname (`pkKey`),
  nicht über den rohen Anzeigenamen. Aliasse („Deca“ ↔ „Deca-Durabolin“) werden zusammengefasst;
  verschiedene Ester desselben Hormons bleiben getrennt (eigene Kinetik).
- **Einheiten** werden nie über Klassen summiert. `massToMg`: `mg`, `mcg`(=µg), `g` → mg;
  `IE`, `ml`, `Tabl.`, `Stk.`, `Zug`, `Einheit` → **keine** Massenumrechnung. Nicht-Massen-
  Einheiten (z. B. HGH in IE) laufen über ein Instant-Rohmodell und werden nur summiert, wenn
  alle Dosen dieselbe Einheit haben.

## 5. Hinterlegte präparatespezifische Parameter (Overlay)

`absH`/`elimH` in Stunden; `factor` = Molmasse-Verhältnis (aus PubChem-Molmassen berechnet).
Vollständige Tabelle inkl. Quellen: `PK-Parameter.csv`. Auszug:

| Präparat | absH (Resorption) | elimH (aktiv) | Wirkstoff | factor | Quelle | offiziell belegt |
|---|---|---|---|---|---|---|
| Testosteron Enanthat | 108 h (4,5 d) | 2 h | Testosteron | 0,720 | Nieschlag/Behre; StatPearls NBK534853 | ja |
| Testosteron Cypionat | 168 h (7 d) | 2 h | Testosteron | 0,699 | StatPearls NBK534853 | ja |
| Testosteron Propionat | 20 h | 2 h | Testosteron | 0,837 | Wikipedia PK Testosteronester | ja |
| Testosteron Undecanoat | 504 h (21 d) | 2 h | Testosteron | 0,631 | Nebido SmPC / Aveed FDA-Label; DrugBank DB13946 | ja |
| Nandrolon Decanoat | 144 h (6 d) | 4,3 h | Nandrolon | 0,640 | Wijnand et al. 1985; Deca-Durabolin SmPC (HPRA) | ja |
| Nandrolon Phenylpropionat | 60 h | 4,3 h | Nandrolon | 0,675 | Richtwert (Analogie) | nein |
| Trenbolon Acetat | 36 h | 3 h | Trenbolon | 0,866 | Richtwert | nein |
| Trenbolon Enanthat | 120 h | 3 h | Trenbolon | 0,707 | Richtwert | nein |
| Trenbolon Hexahydrobenzylcarbonat | 192 h | 3 h | Trenbolon | 0,682 | Richtwert | nein |
| Drostanolon Propionat | 48 h | 3 h | Drostanolon | 0,845 | Richtwert | nein |
| Drostanolon Enanthat | 120 h | 3 h | Drostanolon | 0,731 | Richtwert | nein |
| Boldenon Undecylenat | 336 h | 3 h | Boldenon | 0,633 | Richtwert | nein |
| Methenolon Enanthat | 240 h | 3 h | Methenolon | 0,731 | Richtwert | nein |

Molmassen (g/mol, PubChem): Testosteron 288,42 · Nandrolon 274,40 · Trenbolon 270,37 ·
Drostanolon 304,51 · Boldenon 286,41 · Methenolon 304,47. Ester-Molmassen siehe `pk-model.js`.

Alle übrigen ~360 Substanzen (ohne Overlay) laufen über das **Instant-Fallback** mit der in
`substances-db.js` hinterlegten Halbwertszeit; für diese ist **keine** präparatespezifische
Quelle hinterlegt (Feld „offiziell belegt“ = nein). 77 Substanzen haben gar keine HWZ → keine PK.

## 6. Modellgrenzen (bewusst vereinfacht)

1. **elimH der aktiven Androgene ist generisch** (2–4,3 h). Da `absH ≫ elimH`, bestimmt bei
   Depots fast ausschließlich `absH` die Kurvenform; der genaue elimH-Wert ist unkritisch.
2. **Keine inter-individuelle Variabilität** (Alter, Leber/Niere, Genetik, Öl-Vehikel,
   Injektionsvolumen/-ort). Werte sind Populations-Richtwerte.
3. **F = 1** angenommen (keine Bioverfügbarkeitsverluste modelliert).
4. **Keine aktiven Metaboliten / Protein-Bindung / Verteilungsvolumen** – „Menge“, nicht
   Plasmakonzentration.
5. **Ester mit „Richtwert“** haben keine offizielle Human-PK; Werte sind Literatur-/
   Analogieschätzungen.
6. **Supplements/Designer-Substanzen**: oft keine belastbare PK → `unbekannt`.

## 7. Release-Gate (Punkt: „fachlich validieren vor Veröffentlichung“)

`PK.MODEL_VALIDATED = false`. Dieser Wert MUSS false bleiben, bis eine **Apothekerin/ein
Apotheker oder Pharmakolog:in** Formeln, Parameter und Quellen geprüft hat. Checkliste:

- [ ] Formeln (Instant, Bateman, Depot, Freisetzung) fachlich bestätigt
- [ ] `absH`/`elimH` je Präparat gegen Primärquellen geprüft; „Richtwert“-Einträge bewertet
- [ ] Estermassen-Faktoren (Molmassen) gegengeprüft
- [ ] In-App-Disclaimer ausreichend (jede PK-Ausgabe als Schätzung gekennzeichnet)
- [ ] Danach erst `MODEL_VALIDATED` auf true, mit Prüf-Datum/Name im Commit

Offen: ~15 neue PK-Detail-Strings sind noch nicht in die 14 Sprachdateien übersetzt
(Fallback: Deutsch). Die bestehenden 612 übersetzten Schlüssel bleiben unverändert.

Stand: Commit $commit
