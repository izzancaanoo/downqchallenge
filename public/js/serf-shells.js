/* Página de SERF SHELLS: cada jugador entra con su enlace personal, graba un audio y lanza conchas. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var esc = Serf.esc, STORE = "ddq-serf-clave";
  var key = "", me = null, info = null;
  var clip = null;    // { base64, url } del audio listo para enviar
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
    return Promise.all([api("GET", "api/serf/estado"), usedKey ? api("GET", "api/serf/yo") : null]).then(function (r) {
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
    dropClip();
    round++;
    $("access").hidden = false;
    $("player").hidden = true;
  }

  function render() {
    $("access").hidden = Boolean(me);
    $("player").hidden = !me;
    if (me) renderMe();

    Serf.setHTML($("prizes"), info.castigos.map(function (c) {
      return "<li><b>" + esc(c.nombre) + "</b><span>" + esc(c.detalle) + "</span></li>";
    }).join(""));
    Serf.setHTML($("feed"), info.lanzamientos.length ? info.lanzamientos.map(function (l) {
      var result = l.castigo ? esc(l.castigo) + (l.activo ? " <em>Activo</em>" : ' <em class="ok">Terminado</em>') : "<em>Ruleta por salir</em>";
      return "<li><p><b>" + esc(l.de) + "</b> (" + esc(l.dePareja) + ") a <b>" + esc(l.a) + "</b></p><p>" + result + "</p><time>" + esc(Serf.date(l.fecha)) + "</time></li>";
    }).join("") : '<li class="serf__hint">Todavía no se ha lanzado ninguna.</li>');
  }

  function selected() {
    var r = document.querySelector("#targets input:checked");
    return r ? info.parejas.filter(function (p) { return p.id === r.value; })[0] : null;
  }

  function renderMe() {
    $("meName").textContent = me.nombre;
    $("mePair").textContent = me.pareja.nombre + (me.companero ? " · con " + me.companero : "");
    $("meShells").textContent = me.shells;
    $("meShellsLabel").textContent = me.shells === 1 ? "SERF SHELL del dúo" : "SERF SHELLS del dúo";
    $("obsState").textContent = !me.obsConectados ? "Sin conectar" : me.obsConectados === 1 ? "1 OBS conectado" : me.obsConectados + " OBS conectados";
    $("obsState").classList.toggle("is-on", me.obsConectados > 0);
    $("obsTest").disabled = !me.obsConectados;

    $("actives").hidden = !me.activos.length;
    Serf.setHTML($("activeList"), me.activos.map(function (a) {
      return "<li><b>" + esc(a.nombre) + "</b> <em>" + esc(a.para) + "</em>" + (a.detalle ? "<p>" + esc(a.detalle) + "</p>" : "") + "</li>";
    }).join(""));

    var prev = selected(), rivals = info.parejas.filter(function (p) { return p.id !== me.pareja.id; });
    Serf.setHTML($("targets"), rivals.length ? rivals.map(function (p) {
      return '<label class="target"><input type="radio" name="objetivo" data-f="' + esc(p.id) + '" value="' + esc(p.id) + '">' +
        "<span><b>" + esc(p.nombre) + "</b><small>" + esc(p.jugadores.join(" y ")) + "</small></span></label>";
    }).join("") : '<p class="serf__hint">Todavía no hay más dúos inscritos.</p>');
    if (prev) document.querySelectorAll("#targets input").forEach(function (r) { if (r.value === prev.id) r.checked = true; });

    $("audioBox").hidden = !info.audio;
    if (!info.audio) dropClip();
    updateSend();
  }

  function updateSend() {
    if (!me) return;
    var t = selected(), b = $("sendBtn");
    b.disabled = sending || recording || !info.activo || me.shells < 1 || !t;
    b.textContent = sending ? "Lanzando…"
      : !info.activo ? "Lanzamientos pausados"
      : me.shells < 1 ? "A tu dúo no le quedan SERF SHELLS"
      : t ? "Lanzar a " + t.nombre : "Elige un dúo";
    $("recBtn").disabled = sending || recBusy;
    $("recDelete").disabled = sending;
  }
  $("targets").addEventListener("change", function () { attempt = null; message(""); updateSend(); });

  /* ---------- Grabación ---------- */

  var recording = null, recBusy = false;
  var canRecord = Boolean(window.isSecureContext && navigator.mediaDevices && window.MediaRecorder);
  if (!canRecord) {
    $("recBtn").hidden = true;
    $("recHint").textContent = "Aquí no se puede usar el micrófono: hace falta abrir la web con HTTPS en un navegador actual. Puedes lanzar sin audio.";
  }

  function dropClip() {
    if (clip) URL.revokeObjectURL(clip.url);
    clip = null;
    attempt = null;
    $("recPlayer").pause();
    $("recPlayer").removeAttribute("src");
    $("recPlayer").hidden = $("recDelete").hidden = true;
    $("recTime").textContent = "";
    $("recBtn").textContent = "Grabar audio";
  }

  // Cada navegador graba en un formato distinto: se pasa todo a WAV, que suena en cualquier OBS
  function toWav(blob, rate, seconds) {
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
      }).then(function (out) {
        var pcm = out.getChannelData(0), v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
        var str = function (o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        str(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVEfmt ");
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
        str(36, "data"); v.setUint32(40, pcm.length * 2, true);
        for (var i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
        return new Blob([v], { type: "audio/wav" });
      });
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
    dropClip();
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
        toWav(new Blob(chunks, { type: rec.mimeType }), info.frecuencia, info.segundos).then(function (wav) {
          return toBase64(wav).then(function (base64) {
            if (usedKey !== key) return; // ha salido mientras se preparaba
            clip = { base64: base64, url: URL.createObjectURL(wav) };
            $("recPlayer").src = clip.url;
            $("recPlayer").hidden = $("recDelete").hidden = false;
            $("recTime").textContent = "";
            $("recBtn").textContent = "Grabar otra vez";
          });
        }).catch(function () {
          $("recTime").textContent = "No se pudo preparar el audio. Prueba a grabarlo otra vez.";
        }).finally(function () { recBusy = false; updateSend(); });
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
  $("recDelete").addEventListener("click", function () { dropClip(); $("recBtn").focus(); });

  /* ---------- Acciones ---------- */

  $("launch").addEventListener("submit", function (e) {
    e.preventDefault();
    var t = selected();
    if (!t || $("sendBtn").disabled) return;
    if (!confirm("¿Lanzar una SERF SHELL a «" + t.nombre + "»" + (clip ? " con tu mensaje de voz" : " sin mensaje de voz") + "? No se puede deshacer.")) return;
    attempt = attempt || newId();
    sending = true;
    message("");
    updateSend();
    api("POST", "api/serf/lanzar", { intento: attempt, objetivo: t.id, audio: clip ? clip.base64 : null }).then(function (r) {
      me = r.yo;
      dropClip();
      document.querySelectorAll("#targets input").forEach(function (x) { x.checked = false; });
      message("¡SERF SHELL lanzada a " + t.nombre + "! Les saldrá en OBS y la ruleta hará el resto.");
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

  function flash(btn, text) {
    var old = btn.dataset.label || (btn.dataset.label = btn.textContent);
    btn.textContent = text;
    clearTimeout(btn._t);
    btn._t = setTimeout(function () { btn.textContent = old; }, 2500);
  }
  $("obsCopy").addEventListener("click", function () {
    Serf.copy(Serf.link("obs.html", me.claveObs)).then(function () { flash($("obsCopy"), "Copiado"); }, function (e) { note(e.message); });
  });
  $("obsTest").addEventListener("click", function () {
    api("POST", "api/serf/probar", {}).then(function () { flash($("obsTest"), "Enviada"); }, function (e) { note(e.message); });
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
