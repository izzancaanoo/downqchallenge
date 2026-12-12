/* Página de SERF SHELLS: cada jugador entra con su enlace personal, graba un audio y lanza conchas.
   También la usa borrut.html (body data-modo="borrut"): la de quien lanza la BORRUT SHELL, con su propio enlace. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var BORRUT = document.body.dataset.modo === "borrut";
  var SHELL = BORRUT ? "BORRUT SHELL" : "SERF SHELL";
  var API = BORRUT ? "api/serf/borrut/" : "api/serf/";
  var esc = Serf.esc, STORE = BORRUT ? "ddq-borrut-clave" : "ddq-serf-clave";
  var key = "", me = null, info = null;
  var voice = null;   // la grabación original (muestras), para poder cambiar de efecto sin volver a grabar
  var effect = "normal";
  var clip = null;    // { base64, url } del audio final, ya con el efecto: el que se escucha y se envía
  var attempt = null; // identifica este lanzamiento, para que repetir la petición no gaste otra concha
  var sending = false;

  function stored(value) {
    try {
      if (value === undefined) return localStorage.getItem(STORE) || "";
      if (value) localStorage.setItem(STORE, value); else localStorage.removeItem(STORE);
    } catch (e) { /* sin almacenamiento, la clave dura lo que la pestaña */ }
    return "";
  }
  function readKey(text) {
    var m = String(text || "").trim().match(/(?:[#&]k=|^)([A-Za-z0-9_-]{32,})$/);
    return m ? m[1] : "";
  }
  function newId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) { return b.toString(16).padStart(2, "0"); }).join("");
  }

  function api(method, url, body) {
    var opts = { method: method, cache: "no-store", headers: {} };
    if (key) opts.headers.Authorization = "Bearer " + key;
    if (body) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || "Error " + r.status); e.status = r.status; throw e; }
        return d;
      });
    });
  }
  function note(text) { $("note").textContent = text; $("note").hidden = !text; }
  function message(text, bad) { $("launchMsg").textContent = text; $("launchMsg").className = "serf__msg" + (bad ? " is-bad" : ""); }

  /* ---------- Datos y pintado ---------- */

  function takeHash() {
    var k = readKey(location.hash);
    if (!k) return false;
    key = k;
    stored(k);
    history.replaceState(null, "", location.pathname + location.search); // que la clave no se quede a la vista
    return true;
  }

  var round = 0;
  function refresh() {
    var mine = ++round, usedKey = key;
    return Promise.all([api("GET", API + "estado"), usedKey ? api("GET", API + "yo") : null]).then(function (r) {
      if (mine !== round || usedKey !== key) return; // ya hay una respuesta más nueva en camino
      info = r[0];
      me = r[1];
      note("");
      render();
    }).catch(function (e) {
      if (mine !== round || usedKey !== key) return;
      if (e.status === 401) {
        logout();
        note(e.message);
      } else note("No se puede conectar con el servidor del torneo. Se volverá a intentar solo.");
    });
  }

  function logout() {
    key = "";
    me = null;
    stored("");
    dropVoice();
    round++;
    $("access").hidden = false;
    $("player").hidden = true;
    var nav = document.querySelector(".nav__widgets");
    if (nav && !BORRUT) nav.hidden = true;
  }

  function render() {
    var nav = document.querySelector(".nav__widgets");
    if (nav && !BORRUT) nav.hidden = !me; // la pestaña «Widgets OBS» solo tiene sentido con el enlace personal
    $("access").hidden = Boolean(me);
    $("player").hidden = !me;
    if (me) renderMe();

    Serf.setHTML($("prizes"), info.castigos.map(function (c) {
      return "<li" + (c.premio ? ' class="is-premio"' : "") + "><b>" + esc(c.nombre) + "</b><span>" + esc(c.detalle) + "</span></li>";
    }).join(""));
    Serf.setHTML($("feed"), info.lanzamientos.length ? info.lanzamientos.map(function (l) {
      var result = l.castigo ? esc(l.castigo) + (l.activo ? " <em>Activo</em>" : ' <em class="ok">Terminado</em>') : "<em>Ruleta por salir</em>";
      return "<li" + (l.borrut ? ' class="is-borrut"' : "") + ">" + (l.borrut ? '<p class="feed__tag">BORRUT SHELL</p>' : "") +
        "<p><b>" + esc(l.de) + "</b> a <b>" + esc(l.a) + "</b></p><p>" + result + "</p><time>" + esc(Serf.date(l.fecha)) + "</time></li>";
    }).join("") : '<li class="serf__hint">Todavía no se ha lanzado ninguna.</li>');
  }

  function selected() {
    var r = document.querySelector("#targets input:checked");
    return r ? info.jugadores.filter(function (j) { return j.id === r.value; })[0] : null;
  }

  function renderMe() {
    $("meName").textContent = me.nombre;
    $("mePair").textContent = me.riotId;
    $("meShells").textContent = me.shells;
    $("meShellsLabel").textContent = BORRUT ? (me.shells ? "BORRUT SHELL" : "Ya lanzada") : me.shells === 1 ? "SERF SHELL" : "SERF SHELLS";
    if (BORRUT) $("meShells").hidden = !me.shells;
    if ($("obsState")) $("obsState").textContent = !me.obsConectados ? "Sin conectar" : me.obsConectados === 1 ? "1 OBS conectado" : me.obsConectados + " OBS conectados";
    if ($("obsState")) $("obsState").classList.toggle("is-on", me.obsConectados > 0);

    if ($("actives")) $("actives").hidden = !me.activos.length;
    if ($("activeList")) Serf.setHTML($("activeList"), me.activos.map(function (a) {
      return "<li><b>" + esc(a.nombre) + "</b>" + (a.progreso ? " <em>" + esc(a.progreso) + "</em>" : "") +
        (a.detalle ? "<p>" + esc(a.detalle) + "</p>" : "") + (a.auto ? '<p class="serf__hint">Se quita solo al cumplirlo.</p>' : "") + "</li>";
    }).join(""));

    var prev = selected(), rivals = info.jugadores.filter(function (j) { return j.id !== me.id; });
    Serf.setHTML($("targets"), rivals.length ? rivals.map(function (j) {
      return '<label class="target"><input type="radio" name="objetivo" data-f="' + esc(j.id) + '" value="' + esc(j.id) + '">' +
        "<span><b>" + esc(j.nombre) + "</b><small>" + esc(j.tag) + "</small></span></label>";
    }).join("") : '<p class="serf__hint">Todavía no hay más jugadores inscritos.</p>');
    if (prev) document.querySelectorAll("#targets input").forEach(function (r) { if (r.value === prev.id) r.checked = true; });

    $("audioBox").hidden = !info.audio;
    if (!info.audio && (recording || voice)) { stopRecording(); dropVoice(); }
    updateSend();
  }

  function updateSend() {
    if (!me) return;
    var t = selected(), b = $("sendBtn");
    b.disabled = sending || recording || recBusy || !info.activo || me.shells < 1 || !t;
    b.textContent = sending ? "Lanzando…"
      : recording || recBusy ? "Termina primero el audio"
      : !info.activo ? (BORRUT ? "La BORRUT SHELL ya se ha lanzado" : "Lanzamientos pausados")
      : me.shells < 1 ? (BORRUT ? "La BORRUT SHELL ya se ha lanzado" : "No te quedan SERF SHELLS")
      : t ? "Lanzar a " + t.nombre : "Elige a quién";
    $("recBtn").disabled = sending || recBusy;
    $("recDelete").disabled = sending;
    document.querySelectorAll("#fxList input").forEach(function (r) { r.disabled = sending; });
  }
  $("targets").addEventListener("change", function () { attempt = null; message(""); updateSend(); });

  /* ---------- Grabación ---------- */

  var recording = null, recBusy = false;
  var canRecord = Boolean(window.isSecureContext && navigator.mediaDevices && window.MediaRecorder);
  if (!canRecord) {
    $("recBtn").hidden = true;
    $("recHint").textContent = "Aquí no se puede usar el micrófono: hace falta abrir la web con HTTPS en un navegador actual. Puedes lanzar sin audio.";
  }

  var job = 0; // cada audio que se prepara lleva un número: si se borra o se cambia de efecto, el anterior se descarta

  function dropClip() {
    if (clip) URL.revokeObjectURL(clip.url);
    clip = null;
    attempt = null;
    $("recPlayer").pause();
    $("recPlayer").removeAttribute("src");
    $("recPlayer").load();
  }
  function setEffect(id) {
    effect = id;
    document.querySelectorAll("#fxList input").forEach(function (r) { r.checked = r.value === id; });
  }
  function dropVoice() {
    job++;
    if (voice || clip) recBusy = false; // lo que se estuviera preparando ya no se usa
    voice = null;
    dropClip();
    $("voiceBox").hidden = $("recDelete").hidden = true;
    $("recTime").textContent = "";
    if (!recording) $("recBtn").textContent = "Grabar audio";
  }

  // Aplica el efecto a la grabación original y deja listo el audio que se escucha y se envía
  function makeClip(play) {
    var mine = ++job;
    recBusy = true;
    dropClip();
    $("recTime").textContent = "Preparando el audio…";
    updateSend();
    return Voz.aplicar(voice, info.frecuencia, effect, info.segundos).then(function (samples) {
      var wav = toWav(samples, info.frecuencia);
      return toBase64(wav).then(function (base64) {
        if (mine !== job) return;
        recBusy = false;
        clip = { base64: base64, url: URL.createObjectURL(wav) };
        $("recPlayer").src = clip.url;
        $("voiceBox").hidden = $("recDelete").hidden = false;
        $("recTime").textContent = "";
        $("recBtn").textContent = "Grabar otra vez";
        if (play) $("recPlayer").play().catch(function () { /* si el navegador no deja, queda el botón de reproducir */ });
        updateSend();
      });
    }).catch(function () {
      if (mine !== job) return;
      if (effect === "normal") { recordingFailed(); return; }
      setEffect("normal");
      return makeClip(false).then(function () { if (clip) $("recTime").textContent = "Ese efecto no funciona en este navegador. Se usará tu voz normal."; });
    });
  }
  function recordingFailed() {
    recBusy = false;
    dropVoice();
    $("recTime").textContent = "No se pudo preparar el audio. Prueba a grabarlo otra vez.";
    updateSend();
  }

  $("fxList").innerHTML = Voz.efectos.map(function (e) {
    return '<label class="fx__item"><input type="radio" name="efecto" value="' + esc(e.id) + '"' + (e.id === effect ? " checked" : "") + "><span>" + esc(e.nombre) + "</span></label>";
  }).join("");
  $("fxList").addEventListener("change", function (e) {
    setEffect(e.target.value);
    message("");
    if (voice) makeClip(true);
  });

  // Cada navegador graba en un formato distinto: se pasa todo a muestras (mono) para aplicar los efectos
  // y después a WAV, que suena en cualquier OBS
  function toSamples(blob, rate, seconds) {
    var AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();
    return blob.arrayBuffer()
      .then(function (buf) { return ctx.decodeAudioData(buf); })
      .finally(function () { ctx.close(); })
      .then(function (audio) {
        var off = new OfflineAudioContext(1, Math.max(1, Math.floor(Math.min(audio.duration, seconds) * rate)), rate);
        var src = off.createBufferSource();
        src.buffer = audio;
        src.connect(off.destination);
        src.start();
        return off.startRendering();
      }).then(function (out) { return out.getChannelData(0); });
  }
  function toWav(pcm, rate) {
    var v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    var str = function (o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVEfmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, "data"); v.setUint32(40, pcm.length * 2, true);
    for (var i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
    return new Blob([v], { type: "audio/wav" });
  }
  function toBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result.split(",")[1]); };
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  function startRecording() {
    dropVoice();
    message("");
    recBusy = true;
    updateSend();
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (stream) {
      var rec, chunks = [], t0 = Date.now(), usedKey = key;
      try { rec = new MediaRecorder(stream); rec.start(); }
      catch (e) { stream.getTracks().forEach(function (t) { t.stop(); }); throw e; }
      rec.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
      var tick = setInterval(function () {
        var s = (Date.now() - t0) / 1000;
        $("recTime").textContent = "Grabando: " + Math.min(s, info.segundos).toFixed(1) + " de " + info.segundos + " s";
        if (s >= info.segundos && rec.state === "recording") rec.stop();
      }, 100);
      rec.onstop = function () {
        clearInterval(tick);
        stream.getTracks().forEach(function (t) { t.stop(); });
        recording = null;
        recBusy = true;
        $("recTime").textContent = "Preparando el audio…";
        $("recBtn").textContent = "Grabar audio";
        updateSend();
        toSamples(new Blob(chunks, { type: rec.mimeType }), info.frecuencia, info.segundos).then(function (samples) {
          if (usedKey !== key || !info.audio) { // ha salido, o se han desactivado los audios, mientras se preparaba
            recBusy = false;
            $("recTime").textContent = "";
            updateSend();
            return;
          }
          voice = samples;
          return makeClip(false);
        }).catch(recordingFailed);
      };
      recording = rec;
      recBusy = false;
      $("recBtn").textContent = "Parar";
      updateSend();
    }).catch(function (e) {
      recBusy = false;
      $("recTime").textContent = e.name === "NotAllowedError" ? "Has bloqueado el micrófono. Permítelo en el navegador y vuelve a probar."
        : e.name === "NotFoundError" ? "No se ha encontrado ningún micrófono." : "No se pudo usar el micrófono.";
      updateSend();
    });
  }
  function stopRecording() { if (recording && recording.state === "recording") recording.stop(); }

  $("recBtn").addEventListener("click", function () { if (recording) stopRecording(); else startRecording(); });
  $("recDelete").addEventListener("click", function () { dropVoice(); updateSend(); $("recBtn").focus(); });

  /* ---------- Acciones ---------- */

  function effectName() { return Voz.efectos.filter(function (e) { return e.id === effect; })[0].nombre; }

  $("launch").addEventListener("submit", function (e) {
    e.preventDefault();
    var t = selected();
    if (!t || $("sendBtn").disabled) return;
    if (!confirm("¿Lanzar " + (BORRUT ? "la BORRUT SHELL (solo hay una en todo el torneo)" : "una SERF SHELL") + " a «" + t.nombre + "»" + (!clip ? " sin mensaje de voz" : " con tu mensaje de voz" + (effect === "normal" ? "" : " y el efecto «" + effectName() + "»")) + "? No se puede deshacer.")) return;
    attempt = attempt || newId();
    sending = true;
    $("recPlayer").pause();
    message("");
    updateSend();
    api("POST", API + "lanzar", { intento: attempt, objetivo: t.id, audio: clip ? clip.base64 : null }).then(function (r) {
      me = r.yo;
      dropVoice();
      setEffect("normal");
      document.querySelectorAll("#targets input").forEach(function (x) { x.checked = false; });
      message("¡" + SHELL + " lanzada a " + t.nombre + "! Le saldrá en OBS y la ruleta hará el resto.");
    }).catch(function (err) {
      // Solo si el servidor la rechazó es seguro empezar otro intento; si fue la red, quizá sí llegó
      if (err.status >= 400 && err.status < 500) { attempt = null; message(err.message, true); }
      else message("No hubo respuesta del servidor. Vuelve a pulsar: si ya se había lanzado, no gastarás otra.", true);
    }).finally(function () {
      sending = false;
      if (me) updateSend();
      refresh();
    });
  });

  $("leave").addEventListener("click", function () {
    stopRecording();
    logout();
    message("");
    refresh();
  });
  $("access").addEventListener("submit", function (e) {
    e.preventDefault();
    var k = readKey($("accessKey").value);
    if (!k) { note("Ese enlace no parece correcto. Cópialo entero y vuelve a pegarlo."); return; }
    $("accessKey").value = "";
    key = k;
    stored(k);
    refresh();
  });
  window.addEventListener("hashchange", function () { if (takeHash()) refresh(); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });

  if (!takeHash()) key = readKey(stored());
  $("access").hidden = Boolean(key);
  refresh();
  setInterval(function () { if (!document.hidden && !sending) refresh(); }, 6000);
})();
