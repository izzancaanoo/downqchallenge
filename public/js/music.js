/* Música épica de la intro, sintetizada con Web Audio (sin archivos).
   Tiempos sincronizados con la animación de intro.js / styles.css:
   0.35s kicker · 1.05s caen las letras · 2.25s haz · 2.8s lema · 4.6s destello. */
(function () {
  var AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) { window.DDQMusic = null; return; }

  var ctx = null, master = null, bus = null, verb = null;
  var bed = null;          // gain de la pista "de fondo" (se corta al saltar)
  var startedAt = 0;       // ctx.currentTime equivalente al t=0 de la intro
  var bedPlaying = false;
  var muted = false;
  // Versión suave para quien ya ha visto la intro: campanas en vez de tambores, y mucho más baja
  var soft = false;
  var LEVEL = { epic: 0.9, soft: 0.3 };
  function level() { return muted ? 0 : soft ? LEVEL.soft : LEVEL.epic; }
  try { muted = localStorage.getItem("ddq-muted") === "1"; } catch (e) {}

  // Re menor: Dm -> Bb -> C -> (golpe) D
  var N = { D1: 36.71, A1: 55, D2: 73.42, F2: 87.31, A2: 110, Bb1: 58.27, Bb2: 116.54, C2: 65.41, C3: 130.81,
            D3: 146.83, E3: 164.81, F3: 174.61, G3: 196, A3: 220, Bb3: 233.08, C4: 261.63, D4: 293.66, E4: 329.63,
            F4: 349.23, G4: 392, A4: 440, D5: 587.33 };

  function init() {
    if (ctx) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = level();
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 4;
    comp.attack.value = 0.004; comp.release.value = 0.25;
    master.connect(comp); comp.connect(ctx.destination);

    // reverb de sala grande generada
    verb = ctx.createConvolver();
    var len = ctx.sampleRate * 3.2, ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (var c = 0; c < 2; c++) {
      var d = ir.getChannelData(c);
      for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    verb.buffer = ir;
    var wet = ctx.createGain(); wet.gain.value = 0.38;
    verb.connect(wet); wet.connect(master);

    bus = ctx.createGain(); // seco + envío a reverb
    bus.connect(master); bus.connect(verb);
  }

  var noiseBuf = null;
  function noise() {
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
      var d = noiseBuf.getChannelData(0);
      for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    var s = ctx.createBufferSource(); s.buffer = noiseBuf; return s;
  }

  function env(g, t, a, peak, dur, rel) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    if (dur > a) g.gain.setValueAtTime(peak, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(dur, a) + rel);
  }

  // ---------- instrumentos ----------
  function taiko(out, t, vol) {
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(48, t + 0.22);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.75);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.8);
    // parche
    var n = noise(), f = ctx.createBiquadFilter(), ng = ctx.createGain();
    f.type = "lowpass"; f.frequency.value = 900;
    ng.gain.setValueAtTime(vol * 0.5, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    n.connect(f); f.connect(ng); ng.connect(out); n.start(t); n.stop(t + 0.15);
  }

  function pad(out, t, dur, freqs, vol, cutoff) {
    freqs.forEach(function (fq) {
      [-7, 7].forEach(function (det) {
        var o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
        o.type = "sawtooth"; o.frequency.value = fq; o.detune.value = det;
        var lfo = ctx.createOscillator(), lg = ctx.createGain();
        lfo.frequency.value = 5 + Math.random(); lg.gain.value = 4;
        lfo.connect(lg); lg.connect(o.detune);
        f.type = "lowpass"; f.Q.value = 0.7;
        f.frequency.setValueAtTime(cutoff * 0.5, t);
        f.frequency.linearRampToValueAtTime(cutoff, t + dur * 0.8);
        env(g, t, Math.min(0.6, dur * 0.4), vol / freqs.length, dur, 0.5);
        o.connect(f); f.connect(g); g.connect(out);
        o.start(t); lfo.start(t); o.stop(t + dur + 0.6); lfo.stop(t + dur + 0.6);
      });
    });
  }

  function pluck(out, t, fq, vol) { // ostinato de cuerdas staccato
    var o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = "sawtooth"; o.frequency.value = fq;
    f.type = "lowpass"; f.frequency.setValueAtTime(2600, t); f.frequency.exponentialRampToValueAtTime(500, t + 0.16);
    env(g, t, 0.008, vol, 0.04, 0.14);
    o.connect(f); f.connect(g); g.connect(out); o.start(t); o.stop(t + 0.25);
  }

  function brass(out, t, dur, freqs, vol) {
    freqs.forEach(function (fq) {
      [-5, 5].forEach(function (det) {
        var o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
        o.type = "sawtooth"; o.frequency.value = fq; o.detune.value = det;
        f.type = "lowpass"; f.Q.value = 2;
        f.frequency.setValueAtTime(250, t);
        f.frequency.exponentialRampToValueAtTime(3200, t + 0.08);
        f.frequency.exponentialRampToValueAtTime(700, t + dur);
        env(g, t, 0.03, vol / freqs.length, 0.1, dur);
        o.connect(f); f.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.3);
      });
    });
  }

  function shimmer(out, t, dur, vol) { // brillo del haz
    [N.D5, N.A4 * 2, N.D5 * 2].forEach(function (fq, i) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "triangle"; o.frequency.value = fq;
      env(g, t + i * 0.06, 0.02, vol, 0.05, dur);
      o.connect(g); g.connect(out); o.start(t + i * 0.06); o.stop(t + dur + 0.3);
    });
  }

  function whoosh(out, t, dur, vol, up) {
    var n = noise(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = "bandpass"; f.Q.value = 1.2;
    f.frequency.setValueAtTime(up ? 300 : 4000, t);
    f.frequency.exponentialRampToValueAtTime(up ? 6000 : 300, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + dur * (up ? 0.97 : 0.15));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.05);
    n.connect(f); f.connect(g); g.connect(out); n.start(t); n.stop(t + dur + 0.1);
  }

  // ---------- pista de la intro ----------
  function scheduleBed(base, from) {
    var now = ctx.currentTime;
    function at(sec) { return base + sec; }
    function ok(sec) { return sec >= from; }

    // dron grave que crece
    if (ok(0) || from < 4.6) {
      var t0 = Math.max(now, at(0)), end = at(4.75);
      [N.D1, N.D2, N.A1].forEach(function (fq, i) {
        var o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
        o.type = i === 0 ? "sine" : "sawtooth"; o.frequency.value = fq;
        f.type = "lowpass";
        f.frequency.setValueAtTime(140, t0); f.frequency.exponentialRampToValueAtTime(900, end);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(i === 0 ? 0.35 : 0.12, end - 0.1);
        g.gain.exponentialRampToValueAtTime(0.0001, end + 0.1);
        o.connect(f); f.connect(g); g.connect(bed); o.start(t0); o.stop(end + 0.2);
      });
    }

    // golpes de taiko alineados con la animación
    var hits = [[0.05, 0.9], [1.05, 1], [1.53, 0.8], [2.25, 1], [2.8, 0.7]];
    var r = 3.25, step = 0.2; // redoble que acelera hasta el destello
    while (r < 4.55) { hits.push([r, 0.35 + (r - 3.25) * 0.4]); r += step; step = Math.max(0.05, step * 0.86); }
    hits.forEach(function (h) { if (ok(h[0])) taiko(bed, at(h[0]), h[1]); });

    // armonía
    var chords = [
      [0.35, 1.9, [N.D3, N.F3, N.A3, N.D4], 700],
      [2.25, 1.0, [N.Bb2, N.D3, N.F3, N.Bb3], 1400],
      [3.25, 1.4, [N.C3, N.E3, N.G3, N.C4, N.E4], 2200]
    ];
    chords.forEach(function (c) {
      if (from < c[0] + c[1]) {
        var s = Math.max(c[0], from);
        pad(bed, at(s), c[0] + c[1] - s, c[2], 0.22, c[3]);
      }
    });

    // ostinato desde que caen las letras
    var seq = [N.D3, N.D3, N.A3, N.D3, N.F3, N.D3, N.E3, N.A3,
               N.Bb2 * 2, N.Bb2 * 2, N.F3, N.Bb2 * 2, N.D4, N.C4, N.Bb3, N.A3,
               N.C4, N.C4, N.G3, N.C4, N.E4, N.D4, N.C4, N.E4, N.G4, N.E4, N.G4, N.A4];
    var tt = 1.05, k = 0;
    while (tt < 4.5 && k < seq.length) {
      if (ok(tt)) pluck(bed, at(tt), seq[k], 0.07 + k * 0.002);
      tt += 0.125; k++;
    }

    if (ok(2.25)) { shimmer(bed, at(2.25), 1.6, 0.05); whoosh(bed, at(2.2), 0.7, 0.12, false); }
    if (ok(3.0)) whoosh(bed, at(3.0), 1.55, 0.25, true); // subida al golpe final
    else if (from < 4.5) whoosh(bed, now, at(4.55) - now, 0.25, true);
  }

  // ---------- versión suave ----------
  function bell(out, t, fq, vol, decay) { // campana: fundamental + parcial inarmónico que se apaga antes
    [[1, 1], [2.76, 0.18], [5.4, 0.05]].forEach(function (p) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = fq * p[0];
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol * p[1], t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + decay / p[0] * 1.4);
      o.connect(g); g.connect(out); o.start(t); o.stop(t + decay + 0.1);
    });
  }

  function warmPad(out, t, dur, freqs, vol) { // acorde de senos y triángulos, sin aristas
    freqs.forEach(function (fq, i) {
      var o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      o.type = i % 2 ? "triangle" : "sine"; o.frequency.value = fq; o.detune.value = (i % 2 ? 4 : -4);
      f.type = "lowpass"; f.frequency.value = 1400;
      env(g, t, Math.min(1.2, dur * 0.4), vol / freqs.length, dur, 1.2);
      o.connect(f); f.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 1.4);
    });
  }

  function scheduleSoft(base, from) {
    var now = ctx.currentTime;
    if (from < 4.4) warmPad(bed, Math.max(now, base + from), 4.6 - from, [N.D3, N.A3, N.D4, N.F4 * 1.0595], 0.16);
    // una nota de campana con cada paso de la animación: Re mayor subiendo
    [[0.35, N.A4], [1.05, N.D5], [1.6, N.F4 * 2 * 1.0595], [2.25, N.A4 * 2], [2.8, N.D5 * 2]].forEach(function (n, i) {
      if (n[0] >= from) bell(bed, base + n[0], n[1], 0.1 - i * 0.01, 2.2);
    });
  }

  function softImpact() {
    var t = ctx.currentTime + 0.01;
    var out = ctx.createGain(); out.gain.value = 1; out.connect(bus);
    [N.D4, N.A4, N.D5, N.F4 * 2 * 1.0595].forEach(function (fq, i) { bell(out, t + i * 0.035, fq, 0.09, 3); });
    warmPad(out, t, 1.2, [N.D2 * 2, N.A3, N.D4], 0.12);
  }

  // ---------- golpe final (con el destello) ----------
  function impact() {
    var t = ctx.currentTime + 0.01;
    var out = ctx.createGain(); out.gain.value = 1; out.connect(bus);
    // boom sub
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine"; o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(28, t + 1.8);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(1, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + 2.5);
    taiko(out, t, 1); taiko(out, t + 0.02, 0.8);
    // platillo
    var n = noise(), f = ctx.createBiquadFilter(), ng = ctx.createGain();
    f.type = "highpass"; f.frequency.value = 4500;
    ng.gain.setValueAtTime(0.3, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 2.8);
    n.connect(f); f.connect(ng); ng.connect(out); n.start(t); n.stop(t + 2.9);
    // acorde de metales en Re mayor triunfal
    brass(out, t, 2.6, [N.D2, N.A2, N.D3, N.F3 * 1.0595, N.A3, N.D4], 0.5);
    pad(out, t, 1.6, [N.D3, N.A3, N.D4, N.F4 * 1.0595, N.A4], 0.14, 2600);
  }

  function stopBed(fade) {
    if (!bed) return;
    var b = bed; bed = null; bedPlaying = false;
    var t = ctx.currentTime;
    b.gain.cancelScheduledValues(t);
    b.gain.setValueAtTime(b.gain.value, t);
    b.gain.linearRampToValueAtTime(0, t + (fade || 0.12));
    setTimeout(function () { b.disconnect(); }, ((fade || 0.12) + 0.3) * 1000);
  }

  function startBed(elapsed) {
    stopBed(0.05);
    bed = ctx.createGain(); bed.gain.value = 1; bed.connect(bus);
    var from = Math.max(0, elapsed || 0);
    startedAt = ctx.currentTime + 0.05 - from;
    if (soft) scheduleSoft(startedAt, from); else scheduleBed(startedAt, from);
    bedPlaying = true;
  }

  // ---------- API ----------
  var pending = false; // intro en curso esperando permiso del navegador
  var introT0 = 0;
  var listeners = [];

  window.DDQMusic = {
    // intro.js la llama al empezar la intro. suave: versión baja y tranquila para quien ya ha entrado antes
    start: function (onBlocked, suave) {
      soft = Boolean(suave);
      init();
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setValueAtTime(level(), ctx.currentTime);
      introT0 = performance.now();
      if (ctx.state === "running") { startBed(0); return; }
      pending = true;
      ctx.resume().then(function () {
        if (pending) { pending = false; startBed(0); }
      });
      // si el navegador bloquea el autoplay, se queda suspendido
      setTimeout(function () { if (ctx.state !== "running" && onBlocked) onBlocked(); }, 250);
    },
    // desbloquear con un gesto del usuario (clic o tecla)
    unlock: function () {
      if (!ctx) return Promise.resolve();
      return ctx.resume().then(function () {
        if (pending) { pending = false; startBed((performance.now() - introT0) / 1000); }
      });
    },
    // intro.js la llama al terminar (destello)
    impact: function () {
      if (!ctx) return;
      pending = false;
      var go = function () { stopBed(soft ? 0.4 : 0.1); if (soft) softImpact(); else impact(); };
      if (ctx.state === "running") go(); else ctx.resume().then(go);
    },
    stop: function (fade) { pending = false; if (ctx) stopBed(fade || 0.3); },
    isMuted: function () { return muted; },
    setMuted: function (m) {
      muted = !!m;
      try { localStorage.setItem("ddq-muted", muted ? "1" : "0"); } catch (e) {}
      if (master) {
        var t = ctx.currentTime;
        master.gain.cancelScheduledValues(t);
        master.gain.setValueAtTime(master.gain.value, t);
        master.gain.linearRampToValueAtTime(level(), t + 0.15);
      }
    },
    isRunning: function () { return !!ctx && ctx.state === "running"; }
  };
})();
