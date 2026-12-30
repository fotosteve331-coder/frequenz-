/* Promilleschätzung (Widmark mit Verteilungsfaktor nach Watson). Reine Funktionen. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BAC = factory();
})(this, function () {
  'use strict';
  const MIN = 60000;
  const ELIMINATION = 0.15;   // Promille je Stunde
  const ABSORB_MIN = 30;      // lineare Resorption je Getränk
  const DEFICIT = 0.10;       // Resorptionsdefizit

  const grams = (ml, abv) => ml * abv / 100 * 0.789;

  function missing(p) {
    const list = [];
    if (p.sex !== 'm' && p.sex !== 'f') list.push('Geschlecht');
    if (!(p.age > 0)) list.push('Alter');
    if (!(p.weight > 0)) list.push('Gewicht');
    if (!(p.height > 0)) list.push('Größe');
    return list;
  }

  function factor(p) {
    const tbw = p.sex === 'm'
      ? 2.447 - 0.09516 * p.age + 0.1074 * p.height + 0.3362 * p.weight
      : -2.097 + 0.1069 * p.height + 0.2466 * p.weight;
    const r = 1.055 * tbw / (0.8 * p.weight);
    return Math.min(0.87, Math.max(0.44, r));
  }

  /* drinks: [{ml, abv, time(ms)}]. Simulation in Minutenschritten. */
  function calculate(person, drinks, now) {
    const miss = missing(person);
    if (miss.length) return { missing: miss };
    const r = factor(person);
    const list = drinks.filter(d => d.ml > 0 && d.abv > 0 && isFinite(d.time))
      .map(d => ({
        start: Math.floor(d.time / MIN),
        perMin: grams(d.ml, d.abv) * (1 - DEFICIT) / (r * person.weight) / ABSORB_MIN,
      }))
      .sort((a, b) => a.start - b.start);
    const res = { r, current: 0, peak: 0, peakAt: null, soberAt: null, series: [] };
    if (!list.length) return res;
    const nowMin = Math.floor(now / MIN);
    let t = list[0].start, value = 0, next = 0, active = [];
    const point = () => res.series.push({ t: t * MIN, v: value });
    point();
    for (let guard = 0; guard < 1000000; guard++) {
      while (next < list.length && list[next].start <= t) {
        active.push({ end: list[next].start + ABSORB_MIN, perMin: list[next].perMin });
        next++;
      }
      if (!active.length && value === 0) {
        if (next >= list.length) break;
        point();
        t = list[next].start;           // nüchterne Pause überspringen
        point();
        continue;
      }
      let input = 0;
      for (const a of active) input += a.perMin;
      value = Math.max(0, value + input - ELIMINATION / 60);
      if (value < 1e-9) value = 0;
      t++;
      active = active.filter(a => a.end > t);
      if (value > res.peak) { res.peak = value; res.peakAt = t * MIN; }
      if (t === nowMin) res.current = value;
      if (t % 5 === 0 || t === nowMin || (value === 0 && !active.length)) point();
      if (value === 0 && !active.length) res.soberAt = t * MIN;
    }
    if (res.soberAt !== null && res.soberAt <= now) res.soberAt = null;
    return res;
  }

  function ageWarning(age, hasAlcohol) {
    if (!hasAlcohol || !(age > 0) || age >= 18) return null;
    return age < 16
      ? 'JUGENDSCHUTZ: Unter 16 Jahren darf KEIN Alkohol ausgeschenkt werden!'
      : 'Jugendschutz: Unter 18 Jahren keine Spirituosen; nur Bier, Wein und Sekt ab 16.';
  }

  return { grams, factor, missing, calculate, ageWarning };
});
