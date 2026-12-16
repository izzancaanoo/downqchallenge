/* Página «Widgets OBS»: con el enlace personal de SERF SHELLS (guardado en este navegador o en #k=)
   enseña la vista previa de cada widget y su enlace para OBS. «Música» (DownQMusic) enseña lo que suena
   según el DownQ Client (o la app de Linux, con la clave de música). */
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
    var br = mus.puente, now = mus.ahora;
    var porCliente = br && br.origen === "cliente", porApp = br && !porCliente;
    $("appCmd").textContent = "./start.sh --web " + mus.web + " --clave " + mus.clave;
    if (porCliente) state($("clState"), "Conectado", "is-on");
    else if (porApp) state($("clState"), "Usas la app de Linux", "is-on");
    else state($("clState"), "Sin señal", "");
    // Si se usa la app de Linux, se deja abierta para verla
    if (porApp && !$("musicMore").dataset.auto) { $("musicMore").dataset.auto = "1"; $("musicMore").open = true; }

    $("musicState").textContent = now ? (now.status === "Playing" ? "Sonando" : "En pausa") : br ? "Sin música ahora" : "Sin conectar";
    $("musicState").classList.toggle("is-on", Boolean(now && now.status === "Playing"));
    $("musicNow").innerHTML = now
      ? (now.status === "Playing" ? "Ahora suena" : "En pausa") + " en " + Serf.esc(now.sourceLabel) + ": <b>" + Serf.esc(now.title) + "</b>" + (now.artist ? " · " + Serf.esc(now.artist) : "")
      : br ? "Dale al play y saldrá aquí en unos segundos." : "Abre el DownQ Client con tu música elegida y dale al play.";
  }
  function refreshMusic() {
    return api("GET", "api/musica/yo").then(function (d) { mus = d; renderMusic(); }).catch(function () { /* lo avisa refresh() */ });
  }

  $("musicNewKey").addEventListener("click", function () {
    api("POST", "api/musica/clave").then(function (d) {
      mus = d; renderMusic();
      musicMsg("Clave cambiada. La app de Linux con la clave anterior ya no funciona: copia el comando nuevo.");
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
