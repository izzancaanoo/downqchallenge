/*
 * Reglas de PRZPOINTS y rangos. Las usan la web (js/main.js) y el servidor (server.js),
 * así que la puntuación siempre se calcula igual en los dos sitios.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DDQRules = factory();
})(typeof self !== "undefined" ? self : this, function () {
  var TIERS = ["Hierro", "Bronce", "Plata", "Oro", "Platino", "Esmeralda", "Diamante", "Maestro", "Gran Maestro", "Aspirante"];
  var APEX = TIERS.indexOf("Maestro");
  var DEFAULTS = { victoria: 30, derrota: -10, porDivision: 100, derrotasParaBajar: 3, alBajar: 70 };

  // Escalera completa: Hierro IV ... Diamante I, Maestro, Gran Maestro, Aspirante
  var STEPS = [];
  TIERS.forEach(function (t, i) {
    if (i < APEX) ["IV", "III", "II", "I"].forEach(function (d) { STEPS.push({ tier: t, division: d }); });
    else STEPS.push({ tier: t, division: null });
  });
  var TOP = STEPS.length - 1;

  function config(c) {
    var out = {};
    for (var k in DEFAULTS) out[k] = c && typeof c[k] === "number" ? c[k] : DEFAULTS[k];
    return out;
  }

  // Reproduce el historial ("VVDVD...") partida a partida desde Hierro IV con 0 PRZPOINTS
  function simulate(hist, c) {
    var cfg = config(c);
    var seq = String(hist || "").toUpperCase().replace(/[^VD]/g, "");
    var step = 0, pts = 0, streak = 0, v = 0, d = 0, peak = 0;
    for (var i = 0; i < seq.length; i++) {
      if (seq[i] === "V") {
        v++; streak = 0;
        pts += cfg.victoria;
        while (step < TOP && pts >= cfg.porDivision) { pts -= cfg.porDivision; step++; }
      } else {
        d++; streak++;
        if (pts > 0) pts = Math.max(0, pts + cfg.derrota);
        else if (streak >= cfg.derrotasParaBajar && step > 0) { step--; pts = cfg.alBajar; }
      }
      if (step > peak) peak = step;
    }
    return {
      step: step, tier: STEPS[step].tier, division: STEPS[step].division, pts: pts,
      v: v, d: d, streak: streak, peak: peak,
      // Con 0 puntos y a una derrota de completar la racha: la siguiente le baja
      enRiesgo: step > 0 && pts === 0 && streak === cfg.derrotasParaBajar - 1,
      ultimas: seq.slice(-5)
    };
  }

  // Lo que pasó en cada partida del historial: PRZPOINTS ganados/perdidos, subidas y bajadas
  function timeline(hist, c) {
    var cfg = config(c);
    var seq = String(hist || "").toUpperCase().replace(/[^VD]/g, "");
    var step = 0, pts = 0, streak = 0, out = [];
    for (var i = 0; i < seq.length; i++) {
      var before = step * cfg.porDivision + pts, prevStep = step;
      if (seq[i] === "V") {
        streak = 0;
        pts += cfg.victoria;
        while (step < TOP && pts >= cfg.porDivision) { pts -= cfg.porDivision; step++; }
      } else {
        streak++;
        if (pts > 0) pts = Math.max(0, pts + cfg.derrota);
        else if (streak >= cfg.derrotasParaBajar && step > 0) { step--; pts = cfg.alBajar; }
      }
      out.push({
        win: seq[i] === "V",
        delta: (step * cfg.porDivision + pts) - before,
        sube: step > prevStep, baja: step < prevStep,
        tier: STEPS[step].tier, division: STEPS[step].division, pts: pts
      });
    }
    return out;
  }

  function games(t) { return t.v + t.d; }
  function winrate(t) { var g = games(t); return g ? t.v / g : 0; }

  // Ordena jugadores ya simulados: rango y PRZPOINTS; empate -> % victorias; luego menos partidas
  function compare(c) {
    var cfg = config(c);
    return function (a, b) {
      return (b.step * cfg.porDivision + b.pts) - (a.step * cfg.porDivision + a.pts) ||
        winrate(b) - winrate(a) || games(a) - games(b);
    };
  }

  return { TIERS: TIERS, STEPS: STEPS, DEFAULTS: DEFAULTS, config: config, simulate: simulate, timeline: timeline, compare: compare, games: games, winrate: winrate };
});
