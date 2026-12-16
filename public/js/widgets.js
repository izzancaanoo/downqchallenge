/* Página «Widgets OBS»: con el enlace personal de SERF SHELLS (guardado en este navegador o en #k=)
   enseña la vista previa de cada widget y su enlace para OBS. En «Música» (DownQMusic) se vinculan
   Spotify (OAuth, vuelve aquí con ?spotify=ok|error) y YouTube Music (userscript con la clave de música). */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var STORE = "ddq-serf-clave";
  var key = "", me = null, mus = null;

  function stored(value) {
    try {
      if (value === undefined) return localStorage.getItem(STORE) || "";
      if (value) localStorage.setItem(STORE, value); else localStorage.removeItem(STORE);
    } catch (e) { /* sin almacenamiento */ }
    return "";
  }
  function readKey(text) {
    var m = String(text || "").trim().match(/(?:[#&]k=|^)([A-Za-z0-9_-]{32,})$/);
    return m ? m[1] : "";
  }
  function api(method, url) {
    return fetch(url, { method: method, cache: "no-store", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" } }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || "Error " + r.status); e.status = r.status; throw e; }
        return d;
      });
    });
  }
  function note(text) { $("note").textContent = text; $("note").hidden = !text; }
  function flash(btn, text) {
    var old = btn.dataset.label || (btn.dataset.label = btn.textContent);
    btn.textContent = text;
    clearTimeout(btn._t);
    btn._t = setTimeout(function () { btn.textContent = old; }, 2500);
  }

  function noKey() {
    $("noKey").hidden = false;
    $("widgets").hidden = $("private").hidden = true;
  }

  // Los iframes solo se cargan una vez: si cambia el enlace de OBS, se vuelven a cargar
  var loadedFor = null;
  function render() {
    $("noKey").hidden = true;
    $("widgets").hidden = $("private").hidden = false;
    $("heroText").textContent = "Tus widgets para el directo, " + me.nombre + ": los castigos de las SERF SHELLS, tu rango, el ranking del torneo y la música que suena.";
    $("obsState").textContent = !me.obsConectados ? "Sin conectar" : me.obsConectados === 1 ? "1 OBS conectado" : me.obsConectados + " OBS conectados";
    $("obsState").classList.toggle("is-on", me.obsConectados > 0);
    $("obsTest").disabled = !me.obsConectados;
    $("obsTest").title = me.obsConectados ? "" : "Añade antes el enlace en OBS";
    if (loadedFor !== me.claveObs) {
      loadedFor = me.claveObs;
      $("pvSerf").src = "obs.html#demo";
      $("pvRango").src = "obs-rango.html#k=" + me.claveObs;
      $("pvRanking").src = "obs-ranking.html#k=" + me.claveObs;
      $("pvMusica").src = "obs-musica.html#k=" + me.claveObs + "&demo=1";
    }
  }

  /* ---------- Música (DownQMusic) ---------- */

  function musicMsg(text, bad) {
    $("musicMsg").textContent = text || "";
    $("musicMsg").classList.toggle("is-bad", Boolean(bad));
  }
  function state(el, text, cls) {
    el.textContent = text;
    el.className = "source__state" + (cls ? " " + cls : "");
  }
  function renderMusic() {
    var sp = mus.spotify, br = mus.puente, now = mus.ahora;
    // Spotify
    if (sp.vinculado) {
      state($("spState"), sp.error ? "Con problemas" : "Vinculado", sp.error ? "is-bad" : "is-on");
      $("spText").innerHTML = "Cuenta: <b>" + Serf.esc(sp.cuenta || "tu cuenta de Spotify") + "</b>." +
        (sp.error ? " " + Serf.esc(sp.error) + "." : " Funciona con la app de escritorio, el móvil o la web: con lo que escuches.");
    } else if (!sp.disponible) {
      state($("spState"), "No disponible", "");
      $("spText").textContent = "El organizador todavía no ha activado Spotify en la web. Mientras tanto, puedes usar la app de escritorio de abajo.";
    } else {
      state($("spState"), "Sin vincular", "");
      $("spText").textContent = "Entra con tu cuenta de Spotify y autoriza a DownQChallenge a ver qué estás escuchando. No puede cambiar nada de tu cuenta.";
    }
    $("spLink").hidden = sp.vinculado;
    $("spLink").disabled = !sp.disponible;
    $("spUnlink").hidden = !sp.vinculado;

    // YouTube Music y app de escritorio: llegan por el «puente»
    var base = mus.web + "/api/musica/script/" + mus.clave + "/downqmusic.user.js";
    $("ytInstall").href = base;
    $("appCmd").textContent = "./start.sh --web " + mus.web + " --clave " + mus.clave;
    var porCliente = br && br.origen === "cliente";
    if (porCliente) state($("clState"), "Conectado", "is-on");
    else state($("clState"), "Sin señal", "");
    if (br && !porCliente) state($("ytState"), br.origen === "app" ? "Conectado con la app" : "Conectado", "is-on");
    else state($("ytState"), "Sin señal", "");
    // Si ya se usa otra forma, se deja abierta para verla
    if ((sp.vinculado || (br && !porCliente)) && !$("musicMore").dataset.auto) { $("musicMore").dataset.auto = "1"; $("musicMore").open = true; }

    var on = sp.vinculado || br;
    $("musicState").textContent = now ? (now.status === "Playing" ? "Sonando" : "En pausa") : on ? "Sin música ahora" : "Sin vincular";
    $("musicState").classList.toggle("is-on", Boolean(now && now.status === "Playing"));
    $("musicNow").innerHTML = now
      ? (now.status === "Playing" ? "Ahora suena" : "En pausa") + " en " + Serf.esc(now.sourceLabel) + (porCliente ? " (desde el DownQ Client)" : "") + ": <b>" + Serf.esc(now.title) + "</b>" + (now.artist ? " · " + Serf.esc(now.artist) : "")
      : on ? "Dale al play y saldrá aquí en unos segundos." : "Abre el DownQ Client con tu música elegida y dale al play.";
  }
  function refreshMusic() {
    return api("GET", "api/musica/yo").then(function (d) {
      mus = d; renderMusic();
      if (scrollMusic) { scrollMusic = false; $("musica").scrollIntoView({ block: "start" }); }
    }).catch(function () { /* lo avisa refresh() */ });
  }

  $("spLink").addEventListener("click", function () {
    var btn = $("spLink");
    btn.disabled = true;
    api("POST", "api/musica/spotify/vincular").then(function (d) { location.href = d.url; }, function (e) { btn.disabled = false; musicMsg(e.message, true); });
  });
  $("spUnlink").addEventListener("click", function () {
    api("POST", "api/musica/spotify/desvincular").then(function (d) { mus = d; renderMusic(); musicMsg("Spotify desvinculado."); }, function (e) { musicMsg(e.message, true); });
  });
  $("musicNewKey").addEventListener("click", function () {
    api("POST", "api/musica/clave").then(function (d) {
      mus = d; renderMusic();
      musicMsg("Clave cambiada. El script y la app que tenías ya no funcionan: instálalo otra vez o copia el comando nuevo.");
    }, function (e) { musicMsg(e.message, true); });
  });
  $("appCopy").addEventListener("click", function () {
    Serf.copy($("appCmd").textContent).then(function () { flash($("appCopy"), "Copiado"); }, function (e) { musicMsg(e.message, true); });
  });

  function refresh() {
    return api("GET", "api/serf/yo").then(function (d) {
      me = d;
      note("");
      render();
      refreshMusic();
    }).catch(function (e) {
      if (e.status === 401) { key = ""; stored(""); noKey(); note(e.message); }
      else note("No se puede conectar con el servidor del torneo. Se volverá a intentar solo.");
    });
  }

  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      if (!me) return;
      var url = Serf.link(btn.dataset.copy, me.claveObs) + (btn.dataset.extra ? "&" + btn.dataset.extra : "");
      Serf.copy(url).then(function () { flash(btn, "Copiado"); }, function (e) { note(e.message); });
    });
  });
  $("obsTest").addEventListener("click", function () {
    api("POST", "api/serf/probar").then(function () { flash($("obsTest"), "Enviada"); }, function (e) { note(e.message); });
  });

  // Vuelta de Spotify tras autorizar (o cancelar)
  var back = new URLSearchParams(location.search), scrollMusic = Boolean(back.get("spotify"));
  if (back.get("spotify")) {
    if ($("musicMore")) $("musicMore").open = true;
    if (back.get("spotify") === "ok") musicMsg("¡Spotify vinculado! Dale al play y saldrá en tu widget.");
    else musicMsg(back.get("msg") || "No se pudo vincular Spotify.", true);
    history.replaceState(null, "", location.pathname + location.hash);
  }

  var fromHash = readKey(location.hash);
  if (fromHash) {
    stored(fromHash);
    history.replaceState(null, "", location.pathname + location.search);
  }
  key = fromHash || readKey(stored());
  if (!key) { noKey(); return; }
  refresh();
  setInterval(function () { if (!document.hidden) refresh(); }, 6000);
})();
