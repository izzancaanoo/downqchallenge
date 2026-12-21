/* Pantalla de SERF SHELLS para OBS: recibe los lanzamientos en directo y enseña concha, audio, ruleta y castigo. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var KEY = new URLSearchParams(location.hash.slice(1)).get("k") || "";
  // obs.html#demo: vista previa de la página «Widgets OBS». No se conecta: repite lanzamientos inventados
  // obs.html#demo=borrut: lo mismo con la BORRUT SHELL, alternando un castigo y el premio
  var DEMO = location.hash === "#demo" || location.hash === "#demo=borrut";
  var DEMO_BORRUT = location.hash === "#demo=borrut";
  // El mismo enlace puede estar en varios OBS: este identificador distingue uno de otro, para que cada uno
  // confirme lo que ha enseñado. Si no se puede guardar va vacío y el servidor usa uno común
  var OBS = (function () {
    try {
      var id = localStorage.getItem("ddq-serf-obs");
      if (!id) {
        id = Array.from(crypto.getRandomValues(new Uint8Array(12)), function (b) { return b.toString(16).padStart(2, "0"); }).join("");
        localStorage.setItem("ddq-serf-obs", id);
      }
      return id;
    } catch (e) { return ""; }
  })();
  var queue = [];     // lanzamientos esperando su turno
  var current = null; // { ev, cancel, stopVoice } del que se está enseñando
  var shown = {};     // ya enseñados enteros en esta página

  /* ---------- Conexión ---------- */

  // Sin castigos ni lanzamientos no se enseña nada. El único aviso es que el enlace ya no vale
  function showBadLink() {
    $("status").textContent = "SERF SHELLS: este enlace de OBS ya no vale. Pide uno nuevo al organizador.";
    $("status").hidden = false;
  }

  function connect() {
    fetch("api/serf/obs?k=" + encodeURIComponent(KEY), { cache: "no-store" }).then(function (r) {
      if (r.status === 403) { showBadLink(); return; }
      if (!r.ok) throw new Error("HTTP " + r.status);
      listen();
    }).catch(retry);
  }
  function retry() { setTimeout(connect, 5000); }

  function listen() {
    var es = new EventSource("api/serf/obs/eventos?k=" + encodeURIComponent(KEY) + "&o=" + OBS);
    var on = function (type, fn) { es.addEventListener(type, function (e) { fn(JSON.parse(e.data)); }); };
    on("lanzamiento", enqueue);
    on("pendientes", renderPending);
    on("cancelado", function (d) {
      queue = queue.filter(function (ev) { return ev.id !== d.id; });
      if (current && current.ev.id === d.id) current.cancel();
    });
    on("silenciar", function (d) {
      queue.forEach(function (ev) { if (ev.id === d.id) ev.audio = false; });
      if (current && current.ev.id === d.id) { current.ev.audio = false; current.stopVoice(); }
    });
    // El navegador reconecta solo salvo que el servidor rechace la conexión: entonces se vuelve a comprobar
    es.onerror = function () {
      if (es.readyState === EventSource.CLOSED) retry();
    };
  }

  function post(id) {
    return fetch("api/serf/obs/visto", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ k: KEY, o: OBS, id: id })
    });
  }
  // Avisa de que acaba de salir el resultado de la ruleta: la web pide el clip del directo (una vez, sin insistir)
  function resultado(ev) {
    if (DEMO || ev.prueba || ev.espectador) return; // solo se clipea el directo de quien la recibe
    fetch("api/serf/obs/resultado", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ k: KEY, o: OBS, id: ev.id })
    }).catch(function () {});
  }
  // Confirma que se ha enseñado entero; si falla la red, insiste
  function ack(id) {
    post(id).then(function (r) { if (r.status >= 500) throw new Error(); })
      .catch(function () { setTimeout(function () { ack(id); }, 5000); });
  }

  // Panel fijo con los castigos activos del jugador. Los que acaban de llegar se resaltan un momento
  var known = null;
  function renderPending(list) {
    var el = function (tag, text) { var e = document.createElement(tag); e.textContent = text; return e; };
    $("pending").hidden = !list.length;
    $("pending").classList.toggle("is-compact", list.length > 3); // con muchos, solo los nombres
    var gold = list.some(function (p) { return p.borrut; });
    $("pending").classList.toggle("has-borrut", gold);
    $("pendingIcon").src = gold ? "img/borrut-shell.svg" : "img/serf-shell.svg";
    $("pendingTitle").textContent = list.length === 1 ? "Castigo activo" : "Castigos activos";
    $("pendingList").replaceChildren.apply($("pendingList"), list.map(function (p) {
      var li = document.createElement("li");
      if (p.borrut) li.append(el("span", "BORRUT SHELL"));
      var top = li.appendChild(document.createElement("div"));
      if (p.imagen) {
        var img = top.appendChild(document.createElement("img"));
        img.src = p.imagen;
        img.alt = "";
        img.onerror = function () { img.remove(); };
      }
      top.append(el("b", p.nombre));
      if (p.progreso) top.append(el("em", p.progreso)); // partidas cumplidas de las que pide
      if (p.detalle) li.append(el("p", p.detalle));
      li.className = (p.borrut ? "is-borrut" : "") + (known && !known[p.id] ? " is-new" : "");
      if (p.borrut) li.firstChild.className = "pending__tag";
      return li;
    }));
    known = {};
    list.forEach(function (p) { known[p.id] = true; });
  }

  /* ---------- Sonidos, generados aquí mismo ---------- */

  var AC = window.AudioContext || window.webkitAudioContext;
  var ac = AC ? new AC() : null;

  function tone(freq, to, dur, type, vol, delay) {
    if (!ac || ac.state !== "running") return;
    var t = ac.currentTime + (delay || 0), o = ac.createOscillator(), g = ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination);
    o.start(t); o.stop(t + dur);
  }
  function noise(dur, from, to, vol) {
    if (!ac || ac.state !== "running") return;
    var buf = ac.createBuffer(1, Math.ceil(ac.sampleRate * dur), ac.sampleRate), data = buf.getChannelData(0);
    for (var i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    var t = ac.currentTime, src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    src.buffer = buf;
    f.type = "bandpass";
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.8);
    g.gain.linearRampToValueAtTime(0, t + dur);
    src.connect(f); f.connect(g); g.connect(ac.destination);
    src.start(t);
  }
  var sound = {
    fly: function () { noise(1.45, 250, 2600, 0.5); },
    hit: function () { tone(170, 35, 0.7, "sine", 0.7); tone(900, 120, 0.25, "sawtooth", 0.15); },
    tick: function () { tone(1150, 700, 0.04, "square", 0.08); },
    win: function () { [294, 370, 440, 587, 740].forEach(function (f, i) { tone(f, f, 0.55, "triangle", 0.25, i * 0.11); }); }
  };

  /* ---------- Sonido épico de la BORRUT SHELL ---------- */

  // Todo pasa por un compresor (que no sature) y una reverb de sala grande hecha con ruido
  var bus = null;
  function epicBus() {
    if (bus || !ac) return bus;
    var comp = ac.createDynamicsCompressor(), dry = ac.createGain(), wet = ac.createGain(), rev = ac.createConvolver();
    comp.threshold.value = -14; comp.ratio.value = 6;
    var len = ac.sampleRate * 3.2, ir = ac.createBuffer(2, len, ac.sampleRate);
    for (var ch = 0; ch < 2; ch++) {
      var d = ir.getChannelData(ch);
      for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    rev.buffer = ir;
    dry.gain.value = 0.8; wet.gain.value = 0.45;
    dry.connect(comp); rev.connect(wet); wet.connect(comp); comp.connect(ac.destination);
    bus = { input: ac.createGain() };
    bus.input.connect(dry); bus.input.connect(rev);
    return bus;
  }
  function ready() { return ac && ac.state === "running" && epicBus(); }
  // Una nota con envolvente: ataque, mantiene y se apaga. «cutoff» pasa el sonido por un filtro (metales)
  function note(freq, at, dur, o) {
    o = o || {};
    var t = ac.currentTime + at, osc = ac.createOscillator(), g = ac.createGain(), out = g;
    osc.type = o.type || "sawtooth";
    osc.frequency.setValueAtTime(freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    if (o.detune) osc.detune.value = o.detune;
    var vol = o.vol || 0.1, att = o.attack || 0.02;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + att);
    g.gain.setValueAtTime(vol, t + Math.max(att, dur * 0.4));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    if (o.cutoff) {
      var f = ac.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.setValueAtTime(o.cutoff, t);
      if (o.cutoffTo) f.frequency.exponentialRampToValueAtTime(o.cutoffTo, t + dur);
      g.connect(f); out = f;
    }
    if (o.vibrato) {
      var lfo = ac.createOscillator(), lg = ac.createGain();
      lfo.frequency.value = 5 + Math.random(); lg.gain.value = freq * 0.006;
      lfo.connect(lg); lg.connect(osc.frequency); lfo.start(t); lfo.stop(t + dur + 0.05);
    }
    if (o.band) {
      var bp = ac.createBiquadFilter();
      bp.type = "bandpass"; bp.frequency.value = o.band; bp.Q.value = 0.9;
      out.connect(bp); out = bp;
    }
    out.connect(o.dest || bus.input);
    osc.start(t); osc.stop(t + dur + 0.05);
  }
  // Metales: tres osciladores un poco desafinados por nota, como una sección entera
  function brass(freq, at, dur, vol, cutoff) {
    [-9, 0, 9].forEach(function (dt) { note(freq, at, dur, { detune: dt, vol: vol / 3, attack: 0.05, cutoff: cutoff || 1800, cutoffTo: 700 }); });
  }
  function hiss(at, dur, vol, type, from, to, rising, dest) {
    var t = ac.currentTime + at, buf = ac.createBuffer(1, Math.ceil(ac.sampleRate * dur), ac.sampleRate), data = buf.getChannelData(0);
    for (var i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    var src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    src.buffer = buf;
    f.type = type; f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
    if (rising) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.95); g.gain.linearRampToValueAtTime(0, t + dur); }
    else { g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); }
    src.connect(f); f.connect(g); g.connect(dest || bus.input);
    src.start(t);
  }
  function timpani(at, vol) {
    note(98, at, 1.4, { type: "sine", to: 70, vol: vol || 0.5, attack: 0.005 });
    hiss(at, 0.25, (vol || 0.5) * 0.3, "lowpass", 900, 200);
  }
  var D = 146.83, A = 220, D4 = 293.66, FS = 369.99, A4 = 440, D5 = 587.33, FS5 = 739.99, A5 = 880;
  var epic = {
    // Mientras vuela: redoble que acelera, metales que suben y un viento creciente
    rise: function () {
      if (!ready()) return;
      hiss(0, 1.45, 0.5, "bandpass", 300, 4000, true);
      [D / 2, A / 2, D].forEach(function (f) { note(f, 0, 1.5, { vol: 0.07, attack: 1.2, cutoff: 300, cutoffTo: 3500 }); });
      var t = 0, gap = 0.16;
      while (t < 1.4) { hiss(t, 0.09, 0.12 + t * 0.12, "highpass", 1800, 1800); t += gap; gap = Math.max(0.045, gap * 0.85); }
    },
    // El impacto: golpe grave enorme, platillo y un acorde de toda la orquesta
    impact: function () {
      if (!ready()) return;
      note(60, 0, 2.6, { type: "sine", to: 26, vol: 0.9, attack: 0.005 });
      note(120, 0, 0.5, { type: "triangle", to: 40, vol: 0.4, attack: 0.002 });
      hiss(0, 3.2, 0.35, "highpass", 5000, 2500);
      [D / 2, D, A, D4, FS, A4].forEach(function (f) { brass(f, 0.02, 2.8, 0.09, 2600); });
      timpani(0, 0.6); timpani(0.9, 0.35); timpani(1.15, 0.45);
    },
    // Mientras gira la ruleta: un coro grave que va creciendo
    drone: function (secs) {
      if (!ready()) return;
      [D / 2, A / 2, D, A].forEach(function (f, i) {
        note(f, 0, secs, { vol: 0.045, attack: secs * 0.8, detune: i % 2 ? 7 : -7, cutoff: 400, cutoffTo: 1600 });
        note(f, 0, secs, { type: "triangle", vol: 0.04, attack: secs * 0.7, detune: i % 2 ? -5 : 5 });
      });
      for (var t = 0; t < secs - 0.5; t += 1) timpani(t, 0.18 + 0.25 * t / secs);
    },
    // El resultado: fanfarria. Con el premio, más larga, con campanas
    fanfare: function (premio) {
      if (!ready()) return;
      hiss(0, 3, 0.3, "highpass", 6000, 3000);
      timpani(0, 0.7);
      var mel = [[D4, 0, 0.22], [FS, 0.2, 0.22], [A4, 0.4, 0.22], [D5, 0.6, 1.1], [A4, 1.1, 0.25], [D5, 1.35, 2.6]];
      mel.forEach(function (n) { brass(n[0], n[1], n[2] + 0.2, 0.22); });
      [D, A, D4, FS, A4].forEach(function (f) { brass(f, 1.35, 2.8, 0.08, 2200); });
      timpani(1.35, 0.8); timpani(1.6, 0.4); timpani(1.75, 0.5);
      if (premio) {
        [FS5, A5, D5 * 2, A5, FS5 * 2, A5 * 2].forEach(function (f, i) {
          note(f, 1.4 + i * 0.13, 1.6, { type: "sine", vol: 0.08, attack: 0.005 });
          note(f * 2.01, 1.4 + i * 0.13, 0.9, { type: "sine", vol: 0.03, attack: 0.005 });
        });
        [D4, FS, A4, D5].forEach(function (f) { brass(f, 3.6, 2.8, 0.12, 3000); });
        timpani(3.6, 0.9); hiss(3.6, 3, 0.3, "highpass", 6000, 3000);
      }
    }
  };

  /* ---------- Música de la BORRUT SHELL: como el tráiler de una película ----------
     Re menor (Rem · Sib · Fa · Do), 96 pulsos por minuto: introducción que crece, ritmo de guerra mientras
     se ve la tarjeta y gira la ruleta, y final en re mayor. Todo sintetizado aquí, con su propio volumen
     para poder apagarla poco a poco. */

  var music = (function () {
    var BEAT = 60 / 96, BAR = BEAT * 4, gain = null, timer = null, nextBar = 0, bar = 0;
    var PROG = [
      { bass: 73.42, choir: [293.66, 349.23, 440] },   // Rem
      { bass: 58.27, choir: [233.08, 293.66, 349.23] }, // Sib
      { bass: 87.31, choir: [220, 261.63, 349.23] },    // Fa
      { bass: 65.41, choir: [196, 261.63, 329.63] }     // Do
    ];
    function out() {
      if (gain) return gain;
      gain = ac.createGain();
      gain.connect(bus.input);
      return gain;
    }
    var rel = function (t) { return Math.max(0, t - ac.currentTime); };
    // Coro: tres voces desafinadas por nota, filtradas como una «a» abierta y con vibrato
    function choir(freqs, t, dur, vol, attack) {
      freqs.forEach(function (f) {
        [-12, 0, 12].forEach(function (dt) {
          note(f, rel(t), dur, { detune: dt, vol: vol / 3, attack: attack || 0.6, band: 900, cutoff: 2600, vibrato: true, dest: out() });
        });
      });
    }
    function taiko(t, vol) {
      note(82, rel(t), 0.9, { type: "sine", to: 38, vol: vol, attack: 0.004, dest: out() });
      note(160, rel(t), 0.18, { type: "triangle", to: 60, vol: vol * 0.5, attack: 0.002, dest: out() });
      hiss(rel(t), 0.2, vol * 0.35, "lowpass", 1200, 150, false, out());
    }
    function strings(f, t, dur, vol) {
      note(f, rel(t), dur, { vol: vol, attack: 0.01, cutoff: 1400, cutoffTo: 500, dest: out() });
      note(f * 2, rel(t), dur, { vol: vol * 0.5, attack: 0.01, detune: 6, cutoff: 1800, cutoffTo: 600, dest: out() });
    }
    function brassHit(freqs, t, dur, vol) {
      freqs.forEach(function (f) { [-8, 0, 8].forEach(function (dt) { note(f, rel(t), dur, { detune: dt, vol: vol / 3, attack: 0.03, cutoff: 2200, cutoffTo: 600, dest: out() }); }); });
    }

    // Un compás del ritmo de guerra
    function grooveBar(i, t) {
      var c = PROG[i % 4], b = c.bass, k = Math.min(1, 0.55 + i * 0.08); // va creciendo
      // Cuerdas graves en semicorcheas: raíz, octava, quinta
      var pat = [1, 1, 2, 1, 1.5, 1, 2, 1.5, 1, 1, 2, 1, 1.5, 2, 1.5, 2];
      pat.forEach(function (m, n) { strings(b * 2 * m, t + n * BEAT / 4, BEAT / 4 * 0.9, 0.035 * k); });
      // Taikos: 1, 1y, 2y, 3, 4, 4y
      [[0, 0.9], [0.5, 0.45], [1.5, 0.55], [2, 0.8], [3, 0.6], [3.5, 0.7]].forEach(function (h) { taiko(t + h[0] * BEAT, h[1] * 0.55 * k); });
      choir(c.choir, t, BAR + 0.3, 0.09 * k, 0.4);
      brassHit([b * 2, b * 3, b * 4], t, BEAT * 1.6, 0.16 * k);
      note(b, rel(t), BAR, { type: "sine", vol: 0.25 * k, attack: 0.02, dest: out() }); // bajo
      if (i % 4 === 3) for (var r = 0; r < 8; r++) taiko(t + 2 * BEAT + r * BEAT / 4, (0.25 + r * 0.06) * k); // redoble al acabar la vuelta
    }
    function tick() {
      while (nextBar < ac.currentTime + 0.8) { grooveBar(bar++, nextBar); nextBar += BAR; }
    }

    return {
      // Introducción (unos 4,5 s): coro que crece, trémolo de cuerdas, redoble de taikos y un subidón que corta en seco
      intro: function () {
        if (!ready()) return;
        var t0 = ac.currentTime + 0.05;
        note(36.71, rel(t0), 4.6, { type: "sine", vol: 0.35, attack: 3, dest: out() });
        choir([146.83, 220, 293.66], t0, 4.6, 0.16, 3.6);
        for (var n = 0; n < 36; n++) strings(73.42 * 2 * (n % 2 ? 1.5 : 1), t0 + n * 0.12, 0.1, 0.008 + n * 0.0011);
        var t = 0, gap = 0.5;
        while (t < 4.2) { taiko(t0 + t, 0.2 + t * 0.12); t += gap; gap = Math.max(0.07, gap * 0.82); }
        hiss(rel(t0), 4.35, 0.45, "bandpass", 200, 6000, true, out());
        note(110, rel(t0 + 1), 3.35, { to: 880, vol: 0.05, attack: 3, cutoff: 600, cutoffTo: 5000, dest: out() }); // sirena que sube
      },
      // El ritmo de guerra, en bucle hasta que se llame a final() o stop()
      groove: function (delay) {
        if (!ready()) return;
        clearInterval(timer);
        bar = 0;
        nextBar = ac.currentTime + (delay || 0);
        tick();
        timer = setInterval(tick, 200);
      },
      // Final en re mayor: acorde enorme, coro, fanfarria y platillos. Con el premio, una segunda subida
      final: function (premio) {
        if (!ready()) return;
        clearInterval(timer); timer = null;
        var t0 = Math.max(ac.currentTime + 0.05, nextBar > ac.currentTime + 0.4 ? ac.currentTime + 0.05 : nextBar);
        var DM = [146.83, 220, 293.66, 369.99, 440];
        taiko(t0, 1); taiko(t0 + 0.12, 0.6);
        note(36.71, rel(t0), 6, { type: "sine", vol: 0.45, attack: 0.02, dest: out() });
        brassHit(DM, t0, 5.5, 0.5);
        choir([293.66, 369.99, 440, 587.33], t0, 6, 0.3, 0.3);
        hiss(rel(t0), 3.5, 0.35, "highpass", 6000, 2500, false, out());
        var mel = [[587.33, 0.6, 0.3], [739.99, 0.9, 0.3], [880, 1.2, 1.6], [739.99, 2.9, 0.3], [880, 3.2, 0.3], [1174.66, 3.5, 2.4]];
        mel.forEach(function (m) { brassHit([m[0]], t0 + m[1], m[2] + 0.3, 0.3); });
        [0.6, 1.2, 2.9, 3.5].forEach(function (d) { taiko(t0 + d, 0.6); });
        if (premio) {
          // Campanas y un segundo acorde aún más grande
          [1174.66, 1479.98, 1760, 2349.32, 1760, 2959.96, 3520].forEach(function (f, i) {
            note(f, rel(t0 + 1.2 + i * 0.11), 1.8, { type: "sine", vol: 0.06, attack: 0.004, dest: out() });
          });
          var t1 = t0 + 6;
          for (var r = 0; r < 12; r++) taiko(t1 - 1.2 + r * 0.1, 0.25 + r * 0.05);
          brassHit(DM.concat([587.33, 739.99]), t1, 5, 0.55);
          choir([369.99, 440, 587.33, 739.99], t1, 5.5, 0.32, 0.2);
          note(36.71, rel(t1), 5, { type: "sine", vol: 0.45, attack: 0.02, dest: out() });
          hiss(rel(t1), 3.5, 0.35, "highpass", 6000, 2500, false, out());
          taiko(t1, 1);
        }
      },
      // Se apaga poco a poco; lo siguiente que suene ya va por un volumen nuevo
      stop: function (secs) {
        clearInterval(timer); timer = null;
        var g = gain;
        gain = null;
        if (!g || !ac) return;
        var t = ac.currentTime, s = secs || 0.3;
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(g.gain.value, t);
        g.gain.linearRampToValueAtTime(0.0001, t + s);
        setTimeout(function () { g.disconnect(); }, (s + 0.2) * 1000);
      }
    };
  })();

  /* ---------- Confeti dorado ---------- */

  var confetti = (function () {
    var cv = document.getElementById("confetti"), ctx = cv.getContext("2d"), parts = [], running = false, emitters = [];
    var COLORS = ["#ffd86b", "#fff3cf", "#e2b65c", "#c8902c", "#fffbea", "#f6c445", "#b8862b"];
    function size() {
      var r = window.devicePixelRatio || 1;
      cv.width = innerWidth * r; cv.height = innerHeight * r;
      ctx.setTransform(r, 0, 0, r, 0, 0);
    }
    size();
    addEventListener("resize", size);
    var u = function () { return Math.min(innerWidth, innerHeight) / 100; }; // 1 vmin en píxeles
    // Brasas: puntos de luz que suben despacio desde abajo
    function ember() {
      var k = u();
      parts.push({ ember: true, x: Math.random() * innerWidth, y: innerHeight + k, vx: (Math.random() - 0.5) * 0.15 * k, vy: -(0.25 + Math.random() * 0.5) * k,
        h: (0.25 + Math.random() * 0.45) * k, life: 0, max: 200 + Math.random() * 200, flip: Math.random() * 6.3 });
    }
    function add(x, y, angle, speed) {
      var k = u();
      parts.push({
        x: x, y: y, vx: Math.cos(angle) * speed * k, vy: Math.sin(angle) * speed * k,
        w: (0.8 + Math.random() * 1.1) * k, h: (0.45 + Math.random() * 0.6) * k,
        r: Math.random() * 6.3, vr: (Math.random() - 0.5) * 0.35, flip: Math.random() * 6.3, vf: 0.08 + Math.random() * 0.15,
        c: COLORS[Math.floor(Math.random() * COLORS.length)], round: Math.random() < 0.25, life: 0, shine: Math.random() < 0.3
      });
    }
    function loop() {
      var W = innerWidth, H = innerHeight, k = u();
      ctx.clearRect(0, 0, W, H);
      emitters = emitters.filter(function (e) { e.fn(); return --e.frames > 0; });
      parts = parts.filter(function (p) {
        p.life++;
        if (p.ember) {
          p.x += p.vx + Math.sin(p.life / 20 + p.flip) * 0.08 * k; p.y += p.vy; p.vy -= 0.002 * k;
          if (p.life > p.max || p.y < -2 * k) return false;
          var a = Math.sin(Math.PI * p.life / p.max);
          ctx.globalAlpha = a * 0.35; ctx.fillStyle = "#ffb52e";
          ctx.beginPath(); ctx.arc(p.x, p.y, p.h * 3.2, 0, 6.3); ctx.fill();
          ctx.globalAlpha = a; ctx.fillStyle = "#fff1c2";
          ctx.beginPath(); ctx.arc(p.x, p.y, p.h, 0, 6.3); ctx.fill();
          ctx.globalAlpha = 1;
          return true;
        }
        p.vx *= 0.985; p.vy = p.vy * 0.985 + 0.055 * k;
        p.x += p.vx + Math.sin(p.life / 14 + p.flip) * 0.12 * k; p.y += p.vy;
        p.r += p.vr; p.flip += p.vf;
        if (p.y > H + 5 * k || p.x < -10 * k || p.x > W + 10 * k) return false;
        ctx.save();
        ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.scale(1, Math.cos(p.flip));
        ctx.fillStyle = p.shine && Math.cos(p.flip) > 0.85 ? "#ffffff" : p.c;
        if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.h, 0, 6.3); ctx.fill(); }
        else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
        return true;
      });
      if (parts.length || emitters.length) requestAnimationFrame(loop);
      else { running = false; ctx.clearRect(0, 0, W, H); }
    }
    function start() { if (!running) { running = true; requestAnimationFrame(loop); } }
    return {
      // Dos cañones desde las esquinas de abajo y una explosión desde el centro
      burst: function (n) {
        var W = innerWidth, H = innerHeight;
        for (var i = 0; i < n; i++) {
          add(0, H, -Math.PI / 2 + 0.25 + Math.random() * 0.55, 2.2 + Math.random() * 2.6);
          add(W, H, -Math.PI / 2 - 0.25 - Math.random() * 0.55, 2.2 + Math.random() * 2.6);
          add(W / 2, H / 2, Math.random() * 6.3, 0.6 + Math.random() * 2.4);
        }
        start();
      },
      embers: function (ms) {
        emitters.push({ ember: true, frames: Math.round(ms / 16.7), fn: function () { if (Math.random() < 0.55) ember(); } });
        start();
      },
      stopEmbers: function () { emitters = emitters.filter(function (e) { return !e.ember; }); },
      // Lluvia desde arriba durante «ms»
      rain: function (ms, perFrame) {
        emitters.push({ frames: Math.round(ms / 16.7), fn: function () {
          for (var i = 0; i < perFrame; i++) add(Math.random() * innerWidth, -2 * u(), Math.PI / 2 + (Math.random() - 0.5) * 0.6, 0.3 + Math.random() * 0.6);
        } });
        start();
      }
    };
  })();

  /* ---------- Ruleta ---------- */

  var COLORS = ["#16304f", "#0c1220", "#1c5a78"];
  var GOLD = ["#5a3d0c", "#1a1206", "#8a6317"]; // ruleta de la BORRUT SHELL
  function svg(tag, attrs) {
    var el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }
  // Opciones: textos, u objetos { nombre, imagen } (campeones y roles: la imagen va junto al borde)
  // «premio»: índice del sector del premio de la BORRUT SHELL (se pinta aparte); «gold»: colores dorados
  function drawWheel(options, premio, gold) {
    var wheel = $("wheel"), n = options.length, seg = 360 / n, R = 200, palette = gold ? GOLD : COLORS;
    var withImg = options.some(function (o) { return o && o.imagen; }), S = 44;
    var at = function (deg) {
      var a = (deg - 90) * Math.PI / 180;
      return (R * Math.cos(a)).toFixed(2) + " " + (R * Math.sin(a)).toFixed(2);
    };
    wheel.replaceChildren();
    if (premio >= 0) {
      var defs = wheel.appendChild(svg("defs", {})), grad = defs.appendChild(svg("radialGradient", { id: "premioGrad", cx: 0, cy: 0, r: R, gradientUnits: "userSpaceOnUse" }));
      [["0", "#fff3cf"], [".55", "#ffd86b"], ["1", "#e2b65c"]].forEach(function (s) { grad.appendChild(svg("stop", { offset: s[0], "stop-color": s[1] })); });
    }
    var g = wheel.appendChild(svg("g", {}));
    options.forEach(function (o, i) {
      var name = typeof o === "string" ? o : o.nombre;
      // Que el último color no coincida con el primero, que queda al lado
      var color = i === premio ? "url(#premioGrad)" : palette[i === n - 1 && i % 3 === 0 ? 1 : i % 3];
      g.appendChild(svg("path", {
        d: "M0 0 L" + at(i * seg) + " A" + R + " " + R + " 0 " + (seg > 180 ? 1 : 0) + " 1 " + at((i + 1) * seg) + " Z",
        fill: color, stroke: "#e2b65c", "stroke-width": 2
      }));
      var rot = "rotate(" + ((i + 0.5) * seg - 90) + ")", textEnd = R - 12;
      if (withImg) {
        // La imagen, de pie respecto al sector y pegada al borde; el nombre, entre ella y el centro
        var cx = R - 12 - S / 2, box = g.appendChild(svg("g", { transform: rot + " translate(" + cx + " 0) rotate(90)" }));
        box.appendChild(svg("rect", { class: "slot", x: -S / 2, y: -S / 2, width: S, height: S, rx: 6 }));
        if (o.imagen) {
          var im = box.appendChild(svg("image", { x: -S / 2 + 2, y: -S / 2 + 2, width: S - 4, height: S - 4, preserveAspectRatio: "xMidYMid slice" }));
          im.setAttribute("href", o.imagen);
        }
        textEnd = R - 12 - S - 8;
      }
      var text = g.appendChild(svg("text", { x: textEnd, y: 0, fill: i === premio ? "#2a1a00" : "#f4f1ea", transform: rot }));
      text.textContent = name;
      var max = textEnd - 54; // hueco entre el borde (o la imagen) y la concha del centro
      if (text.getComputedTextLength() > max) {
        text.setAttribute("textLength", max);
        text.setAttribute("lengthAdjust", "spacingAndGlyphs");
      }
    });
    g.appendChild(svg("circle", { r: R, fill: "none", stroke: gold ? "#ffd86b" : "#e2b65c", "stroke-width": gold ? 10 : 7 }));
    return g;
  }

  // «ev»: { opciones, indice, giro }, del lanzamiento o de su segunda ruleta
  function spin(g, ev, run) {
    var seg = 360 / ev.opciones.length, ms = 7000;
    // La flecha está arriba; «giro» (0–1, del servidor) decide en qué punto del sector se para
    var end = 360 * 7 - (ev.indice + 0.5 + (ev.giro - 0.5) * 0.7) * seg;
    return new Promise(function (resolve, reject) {
      var t0 = null, lastSeg = 0, lastTick = 0;
      function frame(now) {
        if (run.cancelled) return reject(run.cancelled);
        if (t0 === null) t0 = now;
        var p = Math.min(1, (now - t0) / ms), angle = end * (1 - Math.pow(1 - p, 4));
        g.setAttribute("transform", "rotate(" + angle + ")");
        var s = Math.floor(angle / seg);
        if (s !== lastSeg && now - lastTick > 45) { sound.tick(); lastTick = now; }
        lastSeg = s;
        if (p < 1) requestAnimationFrame(frame); else resolve();
      }
      requestAnimationFrame(frame);
    });
  }

  /* ---------- Secuencia ---------- */

  function enqueue(ev) {
    if (shown[ev.id]) { ack(ev.id); return; } // se enseñó, pero la confirmación no llegó
    if (current && current.ev.id === ev.id && !current.cancelled) return;
    if (queue.some(function (x) { return x.id === ev.id; })) return;
    queue.push(ev);
    next();
  }

  function next() {
    if (current || !queue.length) return;
    var ev = queue.shift(), rejectCancel;
    var run = {
      ev: ev, cancelled: null,
      stopVoice: function () {},
      cancel: function () {
        run.cancelled = new Error("cancelado");
        run.stopVoice();
        rejectCancel(run.cancelled);
      }
    };
    run.abort = new Promise(function (_, reject) { rejectCancel = reject; });
    run.abort.catch(function () {});
    current = run;
    play(run).then(function () {
      shown[ev.id] = true;
      if (!ev.prueba) ack(ev.id);
    }).catch(function (e) {
      if (!run.cancelled) console.error(e);
    }).then(function () {
      run.stopVoice();
      reset();
      current = null;
      setTimeout(next, 600);
    });
  }

  function wait(ms, run) {
    return Promise.race([new Promise(function (r) { setTimeout(r, ms); }), run.abort]);
  }

  // Con la fuente oculta en OBS no se vería nada: se espera a que esté visible
  function visible(run) {
    if (!document.hidden) return Promise.resolve();
    return Promise.race([new Promise(function (resolve) {
      document.addEventListener("visibilitychange", function check() {
        if (document.hidden) return;
        document.removeEventListener("visibilitychange", check);
        resolve();
      });
    }), run.abort]);
  }

  function reset() {
    ["stage", "hit", "roulette", "result", "pick", "voice"].forEach(function (id) { $(id).hidden = true; });
    $("result").classList.remove("is-premio");
    ["cine", "rays", "omen", "shock"].forEach(function (id) { $(id).classList.remove("is-on"); });
    confetti.stopEmbers();
    music.stop(0.4);
    $("stage").className = "stage";
    $("shell").className = "shell";
    $("flash").className = "flash";
  }

  function voice(ev, run) {
    if (!ev.audio) return Promise.resolve();
    var a = new Audio("api/serf/audio/" + encodeURIComponent(ev.id) + "?k=" + encodeURIComponent(KEY));
    var ended = new Promise(function (resolve) {
      run.stopVoice = function () { a.pause(); resolve(); };
      a.onended = a.onerror = resolve;
      a.play().then(function () { if (!run.cancelled && ev.audio) $("voice").hidden = false; }, resolve);
    });
    // Si algo falla con el audio, la ruleta sale igualmente
    return Promise.race([ended, wait(14000, run)]).then(function () {
      run.stopVoice();
      $("voice").hidden = true;
    });
  }

  async function play(run) {
    var ev = run.ev;
    await visible(run);
    if (ac && ac.state !== "running") ac.resume().catch(function () {});
    reset();
    var B = Boolean(ev.borrut), premio = B && ev.indice === ev.premioIndice;
    $("stage").classList.toggle("is-borrut", B);
    $("shell").src = $("hub").src = B ? "img/borrut-shell.svg" : "img/serf-shell.svg";
    $("hitTitle").textContent = B ? "BORRUT SHELL" : "SERF SHELL";
    $("hitKicker").textContent = DEMO ? "Vista previa" : ev.prueba ? "Esto es una prueba" : B ? "¡Legendaria!" : ev.rebote ? "¡Reverse!" : "¡Impacto!";
    $("toVerb").textContent = ev.rebote ? "se la ha devuelto a" : "se la ha lanzado a";
    $("from").textContent = ev.de;
    $("to").textContent = ev.a;
    $("prizeWho").textContent = (premio ? "¡Premio para " + ev.a + "!" : "Castigo para " + ev.a);
    $("prize").textContent = ev.castigo.nombre;
    $("prizeDetail").textContent = premio ? "+" + ev.puntos + " PRZPOINTS" + (ev.castigo.detalle ? ". " + ev.castigo.detalle : "") : ev.castigo.detalle;
    $("result").classList.toggle("is-premio", premio);

    $("stage").hidden = false;
    if (B) {
      // Escena de cine: se oscurece, franjas negras, rayos de luz y el aviso; luego la concha baja del cielo
      $("cine").classList.add("is-on");
      $("rays").classList.add("is-on");
      $("omen").classList.add("is-on");
      music.intro();
      confetti.embers(60000);
      await wait(2900, run);
      $("shell").classList.add("is-descending");
      await wait(1550, run);
      $("shell").classList.add("is-slammed");
      epic.impact();
      music.groove(1.2);
      $("shock").classList.add("is-on");
      confetti.burst(120); confetti.rain(3000, 4);
    } else {
      $("shell").classList.add("is-flying");
      sound.fly();
      await wait(1430, run);
      sound.hit();
    }
    $("flash").classList.add("is-on");
    $("stage").classList.add("is-shaking");
    $("hit").hidden = false;
    await wait(2600, run);
    await voice(ev, run);
    await wait(1200, run);

    $("hit").hidden = true;
    $("roulette").hidden = false;
    var wheel = drawWheel(ev.opciones, B ? ev.premioIndice : -1, B);
    await wait(900, run);
    await Promise.race([spin(wheel, ev, run), run.abort]);
    await wait(1300, run);

    $("roulette").hidden = true;
    $("result").hidden = false;
    if (B) {
      music.final(premio);
      confetti.burst(premio ? 160 : 100);
      confetti.rain(premio ? 9000 : 4500, premio ? 5 : 3);
      if (premio) setTimeout(function () { if (!run.cancelled) { confetti.burst(160); confetti.rain(4000, 5); } }, 6000);
    } else sound.win();
    var s = ev.sorteo;
    if (!s) resultado(ev); // con segunda ruleta, el clip espera a que salga el campeón o el rol
    if (ev.reverse) {
      // Como la carta del UNO: no hay castigo y la concha vuelve a quien la lanzó
      $("prizeWho").textContent = ev.a + " se libra";
      $("prizeNext").textContent = "La SERF SHELL vuelve a " + ev.de;
      await wait(5000, run);
      $("result").hidden = true;
      $("shell").className = "shell is-returning";
      sound.fly();
      await wait(1600, run);
    } else {
      $("prizeNext").textContent = s ? (s.tipo === "rol" ? "Ahora, el rol…" : "Ahora, el campeón…") : premio ? "Ya suma en la clasificación"
        : ev.ajuste ? (ev.ajuste < 0 ? "Ya se han restado de la clasificación" : "Ya suma en la clasificación") : "En la siguiente partida";
      await wait(s ? 4500 : B ? (premio ? 13000 : 9500) : 9000, run);
    }

    // Campeón Random / Rol Random: segunda ruleta con lo que hay que jugar
    if (s) {
      var won = s.opciones[s.indice];
      // Que las imágenes estén cargadas antes de girar (sin esperar más de 3 s)
      await Promise.race([Promise.all(s.opciones.map(function (o) {
        return new Promise(function (resolve) { var i = new Image(); i.onload = i.onerror = resolve; i.src = o.imagen; });
      })), wait(3000, run)]);
      $("result").hidden = true;
      $("roulette").hidden = false;
      var wheel2 = drawWheel(s.opciones, -1, B);
      await wait(700, run);
      await Promise.race([spin(wheel2, s, run), run.abort]);
      await wait(1300, run);

      $("roulette").hidden = true;
      $("pickWho").textContent = (s.tipo === "rol" ? "Rol para " : "Campeón para ") + ev.a;
      $("pickName").textContent = won.nombre;
      $("pickImg").className = "pick__img" + (s.tipo === "rol" ? " is-role" : "");
      $("pickImg").hidden = !won.imagen;
      if (won.imagen) $("pickImg").src = won.imagen;
      $("pick").hidden = false;
      sound.win();
      resultado(ev);
      await wait(9000, run);
    }
    if (B) { music.stop(2.5); $("cine").classList.remove("is-on"); $("rays").classList.remove("is-on"); confetti.stopEmbers(); }
    $("stage").classList.add("is-out");
    await wait(B ? 1200 : 650, run);
  }

  /* ---------- Vista previa ---------- */

  function demo() {
    var ROL = "https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-clash/global/default/assets/images/position-selector/positions/icon-position-";
    var castigos = ["Karaoke", "Rol Random", "Skin básica", "Comentarista", "De usted", "Acento obligatorio"];
    var roles = [["Top", "top"], ["Jungla", "jungle"], ["Mid", "middle"], ["ADC", "bottom"], ["Support", "utility"]]
      .map(function (r) { return { nombre: r[0], imagen: ROL + r[1] + ".png" }; });
    var n = 0;
    function launchBorrut() {
      var ops = ["Solo un campeón", "Sin sonido", "Mando del chat", "Premio legendario", "Cámara fija", "Directo en susurros", "Sin flash"];
      var premio = n % 2 === 1, i = premio ? 3 : [0, 1, 2, 4, 5, 6][Math.floor(n / 2) % 6];
      enqueue({
        id: "demo-" + n++, prueba: true, de: "Arnau 51", a: "Tú", opciones: ops, indice: i, giro: Math.random(), audio: false,
        castigo: { nombre: ops[i], detalle: premio ? "Suma PRZPOINTS al momento en la clasificación." : "Un castigo muy fuerte para tu siguiente partida." },
        sorteo: null, borrut: true, premioIndice: 3, puntos: 100
      });
    }
    function launch() {
      if (DEMO_BORRUT) { launchBorrut(); return; }
      var rol = n % 2 === 1, i = rol ? 1 : [0, 2, 3][Math.floor(n / 2) % 3];
      enqueue({
        id: "demo-" + n++, prueba: true, de: "Tu rival", a: "Tú", opciones: castigos, indice: i, giro: Math.random(), audio: false,
        castigo: { nombre: castigos[i], detalle: rol ? "Jugar el rol que te toque en la ruleta en la siguiente partida." : "Lo que diga la ruleta, en tu siguiente partida." },
        sorteo: rol ? { tipo: "rol", opciones: roles, indice: Math.floor(Math.random() * 5), giro: Math.random() } : null
      });
    }
    if (!DEMO_BORRUT) renderPending([
      { id: "d1", nombre: "Campeón Random: Annie", detalle: "Jugar el campeón que te toque en la siguiente partida.", imagen: "https://ddragon.leagueoflegends.com/cdn/14.24.1/img/champion/Annie.png" },
      { id: "d2", nombre: "Sin sonido", detalle: "Juega tu siguiente partida con el juego en silencio.", borrut: true }
    ]);
    launch();
    setInterval(function () { if (!current && !queue.length) launch(); }, 4000);
  }

  // La demo abierta tal cual en el navegador (no dentro de «Widgets OBS»): con un fondo oscuro, como un directo
  if (DEMO && window.top === window) document.body.classList.add("is-alone");
  if (DEMO) demo(); else connect();
})();
