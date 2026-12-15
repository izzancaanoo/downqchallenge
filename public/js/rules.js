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
  // premio: PRZPOINTS del premio de la BORRUT SHELL
  // placements: las primeras partidas del torneo, como las de colocación del LoL: cada victoria da
  // victoriaPlacement y las derrotas no quitan nada (ni cuentan para la racha que hace bajar)
  var DEFAULTS = { victoria: 30, derrota: -10, porDivision: 100, derrotasParaBajar: 3, alBajar: 70, premio: 100, placements: 5, victoriaPlacement: 70 };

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

  // Historial: V victoria, D derrota. Con el castigo AEGIS: G victoria que da el doble, P derrota que no quita nada
  // (ni PRZPOINTS ni cuenta para la racha que hace bajar). B: el premio de la BORRUT SHELL, que suma cfg.premio.
  // (-50), (+30)…: PRZPOINTS que se suman o restan de golpe (castigos como «-50»). B y los (n) no son partidas
  function clean(hist) { return String(hist || "").toUpperCase().match(/\([+-]?\d+\)|[VDGPB]/g) || []; }
  function isWin(r) { return r === "V" || r === "G"; }
  function isGame(r) { return r === "V" || r === "D" || r === "G" || r === "P"; }

  // Aplica una partida al estado { step, pts, streak, games }
  function apply(st, r, cfg) {
    if (isGame(r) && st.games++ < cfg.placements) {
      if (isWin(r)) {
        st.pts += cfg.victoriaPlacement * (r === "G" ? 2 : 1);
        while (st.step < TOP && st.pts >= cfg.porDivision) { st.pts -= cfg.porDivision; st.step++; }
      }
      return;
    }
    if (r.charAt(0) === "(") {
      var n = parseInt(r.slice(1), 10);
      st.pts += n;
      while (st.step < TOP && st.pts >= cfg.porDivision) { st.pts -= cfg.porDivision; st.step++; }
      // Si se queda por debajo de 0, baja de división (en Hierro IV se queda en 0)
      while (st.pts < 0) {
        if (st.step > 0) { st.step--; st.pts += cfg.porDivision; } else st.pts = 0;
      }
      return;
    }
    if (isWin(r) || r === "B") {
      if (r !== "B") st.streak = 0;
      st.pts += r === "B" ? cfg.premio : cfg.victoria * (r === "G" ? 2 : 1);
      while (st.step < TOP && st.pts >= cfg.porDivision) { st.pts -= cfg.porDivision; st.step++; }
    } else if (r === "D") {
      st.streak++;
      if (st.pts > 0) st.pts = Math.max(0, st.pts + cfg.derrota);
      else if (st.streak >= cfg.derrotasParaBajar && st.step > 0) { st.step--; st.pts = cfg.alBajar; }
    }
  }

  // Reproduce el historial ("VVDVD...") partida a partida desde Hierro IV con 0 PRZPOINTS
  function simulate(hist, c) {
    var cfg = config(c);
    var seq = clean(hist);
    var st = { step: 0, pts: 0, streak: 0, games: 0 }, v = 0, d = 0, peak = 0;
    for (var i = 0; i < seq.length; i++) {
      if (isWin(seq[i])) v++; else if (isGame(seq[i])) d++;
      apply(st, seq[i], cfg);
      if (st.step > peak) peak = st.step;
    }
    var step = st.step, pts = st.pts, streak = st.streak;
    return {
      step: step, tier: STEPS[step].tier, division: STEPS[step].division, pts: pts,
      v: v, d: d, streak: streak, peak: peak,
      // Con 0 puntos y a una derrota de completar la racha: la siguiente le baja
      placementsRestantes: Math.max(0, cfg.placements - st.games),
      enRiesgo: step > 0 && pts === 0 && streak === cfg.derrotasParaBajar - 1,
      ultimas: seq.filter(isGame).slice(-5).join("").replace(/G/g, "V").replace(/P/g, "D")
    };
  }

  // Lo que pasó en cada partida del historial: PRZPOINTS ganados/perdidos, subidas y bajadas
  function timeline(hist, c) {
    var cfg = config(c);
    var seq = clean(hist);
    var st = { step: 0, pts: 0, streak: 0, games: 0 }, out = [];
    for (var i = 0; i < seq.length; i++) {
      var before = st.step * cfg.porDivision + st.pts, prevStep = st.step, placement = isGame(seq[i]) && st.games < cfg.placements;
      apply(st, seq[i], cfg);
      out.push({
        win: isWin(seq[i]), aegis: seq[i] === "G" || seq[i] === "P", premio: seq[i] === "B", placement: placement, ajuste: seq[i].charAt(0) === "(",
        delta: (st.step * cfg.porDivision + st.pts) - before,
        sube: st.step > prevStep, baja: st.step < prevStep,
        tier: STEPS[st.step].tier, division: STEPS[st.step].division, pts: st.pts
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
