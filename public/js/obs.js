/* Pantalla de SERF SHELLS para OBS: recibe los lanzamientos en directo y enseña concha, audio, ruleta y castigo. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var KEY = new URLSearchParams(location.hash.slice(1)).get("k") || "";
  // obs.html#demo: vista previa de la página «Widgets OBS». No se conecta: repite lanzamientos inventados
  var DEMO = location.hash === "#demo";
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
    $("pendingTitle").textContent = list.length === 1 ? "Castigo activo" : "Castigos activos";
    $("pendingList").replaceChildren.apply($("pendingList"), list.map(function (p) {
      var li = document.createElement("li"), top = li.appendChild(document.createElement("div"));
      if (p.imagen) {
        var img = top.appendChild(document.createElement("img"));
        img.src = p.imagen;
        img.alt = "";
        img.onerror = function () { img.remove(); };
      }
      top.append(el("b", p.nombre));
      if (p.detalle) li.append(el("p", p.detalle));
      if (known && !known[p.id]) li.className = "is-new";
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

  /* ---------- Ruleta ---------- */

  var COLORS = ["#16304f", "#0c1220", "#1c5a78"];
  function svg(tag, attrs) {
    var el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }
  // Opciones: textos, u objetos { nombre, imagen } (campeones y roles: la imagen va junto al borde)
  function drawWheel(options) {
    var wheel = $("wheel"), n = options.length, seg = 360 / n, R = 200;
    var withImg = options.some(function (o) { return o && o.imagen; }), S = 44;
    var at = function (deg) {
      var a = (deg - 90) * Math.PI / 180;
      return (R * Math.cos(a)).toFixed(2) + " " + (R * Math.sin(a)).toFixed(2);
    };
    wheel.replaceChildren();
    var g = wheel.appendChild(svg("g", {}));
    options.forEach(function (o, i) {
      var name = typeof o === "string" ? o : o.nombre;
      // Que el último color no coincida con el primero, que queda al lado
      var color = COLORS[i === n - 1 && i % 3 === 0 ? 1 : i % 3];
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
      var text = g.appendChild(svg("text", { x: textEnd, y: 0, fill: "#f4f1ea", transform: rot }));
      text.textContent = name;
      var max = textEnd - 54; // hueco entre el borde (o la imagen) y la concha del centro
      if (text.getComputedTextLength() > max) {
        text.setAttribute("textLength", max);
        text.setAttribute("lengthAdjust", "spacingAndGlyphs");
      }
    });
    g.appendChild(svg("circle", { r: R, fill: "none", stroke: "#e2b65c", "stroke-width": 7 }));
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
    $("hitKicker").textContent = DEMO ? "Vista previa" : ev.prueba ? "Esto es una prueba" : ev.rebote ? "¡Reverse!" : "¡Impacto!";
    $("toVerb").textContent = ev.rebote ? "se la ha devuelto a" : "se la ha lanzado a";
    $("from").textContent = ev.de;
    $("to").textContent = ev.a;
    $("prizeWho").textContent = "Castigo para " + ev.a;
    $("prize").textContent = ev.castigo.nombre;
    $("prizeDetail").textContent = ev.castigo.detalle;

    $("stage").hidden = false;
    $("shell").classList.add("is-flying");
    sound.fly();
    await wait(1430, run);

    sound.hit();
    $("flash").classList.add("is-on");
    $("stage").classList.add("is-shaking");
    $("hit").hidden = false;
    await wait(2600, run);
    await voice(ev, run);
    await wait(1200, run);

    $("hit").hidden = true;
    $("roulette").hidden = false;
    var wheel = drawWheel(ev.opciones);
    await wait(900, run);
    await Promise.race([spin(wheel, ev, run), run.abort]);
    await wait(1300, run);

    $("roulette").hidden = true;
    $("result").hidden = false;
    sound.win();
    var s = ev.sorteo;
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
      $("prizeNext").textContent = s ? (s.tipo === "rol" ? "Ahora, el rol…" : "Ahora, el campeón…") : "En la siguiente partida";
      await wait(s ? 4500 : 9000, run);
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
      var wheel2 = drawWheel(s.opciones);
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
      await wait(9000, run);
    }
    $("stage").classList.add("is-out");
    await wait(650, run);
  }

  /* ---------- Vista previa ---------- */

  function demo() {
    var ROL = "https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-clash/global/default/assets/images/position-selector/positions/icon-position-";
    var castigos = ["Karaoke", "Rol Random", "Skin básica", "Comentarista", "De usted", "Acento obligatorio"];
    var roles = [["Top", "top"], ["Jungla", "jungle"], ["Mid", "middle"], ["ADC", "bottom"], ["Support", "utility"]]
      .map(function (r) { return { nombre: r[0], imagen: ROL + r[1] + ".png" }; });
    var n = 0;
    function launch() {
      var rol = n % 2 === 1, i = rol ? 1 : [0, 2, 3][Math.floor(n / 2) % 3];
      enqueue({
        id: "demo-" + n++, prueba: true, de: "Tu rival", a: "Tú", opciones: castigos, indice: i, giro: Math.random(), audio: false,
        castigo: { nombre: castigos[i], detalle: rol ? "Jugar el rol que te toque en la ruleta en la siguiente partida." : "Lo que diga la ruleta, en tu siguiente partida." },
        sorteo: rol ? { tipo: "rol", opciones: roles, indice: Math.floor(Math.random() * 5), giro: Math.random() } : null
      });
    }
    renderPending([{ id: "d1", nombre: "Campeón Random: Annie", detalle: "Jugar el campeón que te toque en la siguiente partida.", imagen: null }]);
    launch();
    setInterval(function () { if (!current && !queue.length) launch(); }, 4000);
  }

  if (DEMO) demo(); else connect();
})();
