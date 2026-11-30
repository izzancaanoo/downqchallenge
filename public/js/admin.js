/* Panel de admin: parejas, Riot IDs, fechas y sincronización con Riot. Habla con server.js. */
(function () {
  var TIER_COLOR = {
    "Hierro": "#8a7a72", "Bronce": "#b8794a", "Plata": "#a9b6c4", "Oro": "#e2b65c", "Platino": "#3fc2b2",
    "Esmeralda": "#34c77b", "Diamante": "#7b95ff", "Maestro": "#b867ff", "Gran Maestro": "#ff5468", "Aspirante": "#ffd86b"
  };
  var $ = function (id) { return document.getElementById(id); };
  var openGames = {}; // qué listas de partidas están desplegadas, para mantenerlas al refrescar
  var state = null;

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  function api(method, url, body) {
    var opts = { method: method, credentials: "same-origin", headers: {} };
    if (method !== "GET") {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body || {});
    }
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) {
          var e = new Error(data.error || "Error " + r.status);
          e.status = r.status; e.data = data;
          throw e;
        }
        return data;
      });
    });
  }

  var toastTimer;
  function toast(msg, bad) {
    var t = $("toast");
    t.textContent = msg;
    t.className = "toast" + (bad ? " toast--bad" : "");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, bad ? 7000 : 3500);
  }

  function busy(btn, on, label) {
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || "Guardando…"; }
    else if (btn.dataset.label) btn.textContent = btn.dataset.label;
    btn.disabled = on;
  }

  var fmtDate = new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "short" });
  function toLocalInput(iso) {
    var d = new Date(iso);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  /* ---------- Arranque ---------- */

  function show(view) {
    $("offline").hidden = view !== "offline";
    $("loginForm").hidden = view !== "login";
    $("panel").hidden = view !== "panel";
    $("logoutBtn").hidden = view !== "panel";
    window.AdminSerf.start(view === "panel", { api: api, toast: toast, expired: function () { show("login"); } });
  }

  function boot() {
    api("GET", "api/admin/estado").then(function (s) { render(s); show("panel"); })
      .catch(function (e) {
        if (e.status === 401) { show("login"); $("loginForm").password.focus(); }
        else show("offline");
      });
  }

  $("loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, btn = f.querySelector("button"), msg = f.querySelector(".form-msg");
    msg.textContent = "";
    busy(btn, true, "Entrando…");
    api("POST", "api/admin/login", { password: f.password.value })
      .then(function () { f.reset(); boot(); })
      .catch(function (err) { msg.textContent = err.message; })
      .finally(function () { busy(btn, false); });
  });

  $("logoutBtn").addEventListener("click", function (e) {
    e.preventDefault();
    api("POST", "api/admin/logout").finally(function () { show("login"); });
  });

  /* ---------- Render ---------- */

  function render(s) {
    state = s;

    var every = " · región " + esc(s.region) + " · se buscan partidas cada " + s.cadaMinutos + " min";
    $("riotStatus").innerHTML = !s.riotConfigurado
      ? '<b class="bad">Sin clave de Riot.</b> Añade <code>RIOT_API_KEY</code> en el archivo <code>.env</code> y reinicia el servidor.'
      : s.riotClave === "rechazada"
        ? '<b class="bad">Riot rechaza la clave.</b> Ha caducado o está mal copiada: genera otra, ponla en <code>.env</code> y reinicia el servidor.'
        : s.riotClave === "ok"
          ? '<b class="ok">Clave de Riot válida</b>' + every
          : '<b>Comprobando la clave de Riot…</b>' + every;
    renderKey(s.clave);
    $("syncStatus").textContent = s.sincronizando ? "Buscando partidas ahora mismo…"
      : s.sincronizado ? "Última búsqueda: " + fmtDate.format(new Date(s.sincronizado)) : "Todavía no se ha buscado ninguna partida.";
    $("syncError").hidden = !s.ultimoError;
    $("syncError").textContent = s.ultimoError ? "Último error: " + s.ultimoError : "";
    $("syncBtn").disabled = !s.riotConfigurado || s.sincronizando;

    var df = $("datesForm");
    if (document.activeElement !== df.inicio && document.activeElement !== df.fin) {
      df.inicio.value = toLocalInput(s.config.inicio);
      df.fin.value = toLocalInput(s.config.fin);
    }

    $("pairCount").textContent = s.parejas.length ? s.parejas.length + (s.parejas.length === 1 ? " pareja" : " parejas") : "";
    $("noPairs").hidden = s.parejas.length > 0;
    $("pairs").innerHTML = s.parejas.map(pairCard).join("");
  }

  /* ---------- Clave de Riot y cuenta atrás ---------- */

  var keyMeta = null;
  function renderKey(k) {
    keyMeta = k;
    var st = $("keyStatus");
    if (!k || !k.mascara) st.innerHTML = '<b class="bad">No hay clave.</b> Pega una abajo para empezar a detectar partidas.';
    else if (k.estado === "rechazada") st.innerHTML = '<b class="bad">Riot rechaza la clave ' + esc(k.mascara) + ".</b> Ha caducado o está mal copiada: pega una nueva.";
    else st.innerHTML = '<b class="' + (k.estado === "ok" ? "ok" : "") + '">' + (k.estado === "ok" ? "Clave válida" : "Comprobando clave") + "</b> · " + esc(k.mascara) +
      (k.personal ? " · Personal API Key, no caduca" : k.caduca ? "" : " · No se sabe cuándo caduca: pégala aquí para activar el contador");
    tickKey();
  }

  function tickKey() {
    var k = keyMeta, box = $("keyTimer");
    box.hidden = !(k && k.caduca && k.estado !== "rechazada");
    if (box.hidden) return;
    var total = new Date(k.caduca) - new Date(k.guardada);
    var left = new Date(k.caduca) - Date.now();
    var count = $("keyCount");
    if (left <= 0) {
      $("keyTimerLabel").textContent = "Estado";
      count.textContent = "Caducada";
      box.className = "apikey__timer is-dead";
      $("keyBar").style.width = "0%";
      return;
    }
    var h = Math.floor(left / 3600e3), m = Math.floor(left / 60e3) % 60, sec = Math.floor(left / 1000) % 60;
    $("keyTimerLabel").textContent = "Caduca en";
    count.textContent = h + ":" + String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
    count.title = "Caduca el " + fmtDate.format(new Date(k.caduca));
    box.className = "apikey__timer" + (left < 2 * 3600e3 ? " is-low" : "");
    $("keyBar").style.width = Math.max(0, Math.min(100, left / total * 100)).toFixed(2) + "%";
  }
  setInterval(tickKey, 1000);

  $("keyForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, btn = f.querySelector("button[type=submit]"), msg = f.querySelector(".form-msg");
    msg.textContent = "";
    busy(btn, true, "Probando con Riot…");
    api("PUT", "api/admin/clave", { clave: f.clave.value, personal: f.personal.checked })
      .then(function (r) { f.reset(); afterSave(r, "Clave guardada y funcionando"); })
      .catch(function (err) { msg.textContent = err.message; })
      .finally(function () { busy(btn, false); });
  });

  function linkBadge(j) {
    return j.vinculado
      ? '<span class="link-badge ok" title="Cuenta encontrada en Riot">Vinculada</span>'
      : '<span class="link-badge" title="Se vinculará en la próxima búsqueda con la clave de Riot">Pendiente</span>';
  }

  function pairCard(p) {
    var games = p.partidas.map(function (m) {
      var origin = m.origen === "riot"
        ? '<span class="game__origin" title="' + esc(m.id) + '">Riot · ' + esc(m.id) + "</span>"
        : '<span class="game__origin">Manual</span>';
      return '<li class="game">' +
        '<span class="game__res ' + (m.win ? "w" : "l") + '">' + (m.win ? "V" : "D") + "</span>" +
        '<span class="game__date">' + esc(fmtDate.format(new Date(m.fecha))) + "</span>" + origin +
        '<button type="button" class="link-btn" data-act="del-game" data-game="' + esc(m.id) + '">Quitar</button>' +
        "</li>";
    }).join("");

    return '<article class="card pair" data-id="' + esc(p.id) + '" style="--tc:' + (TIER_COLOR[p.tier] || "#e2b65c") + '">' +
      '<header class="pair__head">' +
        '<span class="pair__pos">' + p.puesto + "</span>" +
        "<div>" +
          '<h3 class="pair__name">' + esc(p.nombre) + "</h3>" +
          '<p class="pair__stats"><b>' + esc(p.rango) + "</b> · " + p.pts + " PRZPOINTS · " + p.v + "V / " + p.d + "D" +
          (p.enRiesgo ? ' <span class="risk">Riesgo de bajar</span>' : "") + "</p>" +
        "</div>" +
      "</header>" +
      '<form class="pair__form" data-act="save">' +
        '<div class="pair-form__grid">' +
          '<label class="field"><span>Nombre de la pareja</span><input name="nombre" maxlength="40" required value="' + esc(p.nombre) + '"></label>' +
          '<label class="field"><span>Jugador 1 · Riot ID ' + linkBadge(p.jugadores[0]) + '</span><input name="j1" required spellcheck="false" autocomplete="off" value="' + esc(p.jugadores[0].riotId) + '"></label>' +
          '<label class="field"><span>Jugador 2 · Riot ID ' + linkBadge(p.jugadores[1]) + '</span><input name="j2" required spellcheck="false" autocomplete="off" value="' + esc(p.jugadores[1].riotId) + '"></label>' +
        "</div>" +
        '<div class="pair-form__actions">' +
          '<button class="btn btn--ghost btn--sm" type="submit">Guardar cambios</button>' +
          '<button class="btn btn--danger btn--sm" type="button" data-act="del-pair">Borrar pareja</button>' +
          '<p class="form-msg" role="alert"></p>' +
        "</div>" +
      "</form>" +
      '<details class="pair__games"' + (openGames[p.id] ? " open" : "") + ">" +
        "<summary>Partidas (" + p.partidas.length + ")</summary>" +
        '<div class="pair__manual">' +
          '<span class="hint">Si Riot falla o hay que corregir algo:</span>' +
          '<button type="button" class="btn btn--ghost btn--sm" data-act="add-game" data-win="1">+ Victoria</button>' +
          '<button type="button" class="btn btn--ghost btn--sm" data-act="add-game" data-win="0">+ Derrota</button>' +
        "</div>" +
        (games ? '<ul class="games">' + games + "</ul>" : '<p class="hint">Sin partidas todavía.</p>') +
      "</details>" +
    "</article>";
  }

  /* ---------- Acciones ---------- */

  function afterSave(r, okMsg) {
    render(r.estado);
    if (r.avisos && r.avisos.length) toast(r.avisos.join(" "), true);
    else if (okMsg) toast(okMsg);
  }

  function readPairForm(f) {
    return { nombre: f.nombre.value, jugadores: [f.j1.value, f.j2.value] };
  }

  $("newPairForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, btn = f.querySelector("button[type=submit]"), msg = f.querySelector(".form-msg");
    msg.textContent = "";
    busy(btn, true, "Comprobando cuentas…");
    api("POST", "api/admin/parejas", readPairForm(f))
      .then(function (r) { f.reset(); afterSave(r, "Pareja añadida"); })
      .catch(function (err) { msg.textContent = err.message; })
      .finally(function () { busy(btn, false); });
  });

  $("datesForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, btn = f.querySelector("button");
    busy(btn, true);
    api("PUT", "api/admin/config", { inicio: new Date(f.inicio.value).toISOString(), fin: new Date(f.fin.value).toISOString() })
      .then(function (r) {
        afterSave(r, "Fechas guardadas" + (r.quitadas ? " · " + r.quitadas + (r.quitadas === 1 ? " partida quitada por quedar" : " partidas quitadas por quedar") + " fuera del plazo" : ""));
      })
      .catch(function (err) { toast(err.message, true); })
      .finally(function () { busy(btn, false); });
  });

  $("syncBtn").addEventListener("click", function () {
    var btn = $("syncBtn");
    busy(btn, true, "Buscando… (puede tardar)");
    api("POST", "api/admin/sync")
      .then(function (r) {
        render(r.estado);
        var msg = r.mensaje || (r.nuevas ? r.nuevas + (r.nuevas === 1 ? " partida nueva" : " partidas nuevas") : "No hay partidas nuevas");
        toast(msg + (r.errores && r.errores.length ? " · con errores, mira arriba" : ""), Boolean(r.errores && r.errores.length));
      })
      .catch(function (err) { if (err.data && err.data.estado) render(err.data.estado); toast(err.message, true); })
      .finally(function () { busy(btn, false); btn.disabled = !state.riotConfigurado; });
  });

  var pairs = $("pairs");

  pairs.addEventListener("toggle", function (e) {
    var card = e.target.closest(".pair");
    if (card && e.target.matches("details")) openGames[card.dataset.id] = e.target.open;
  }, true);

  pairs.addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, card = f.closest(".pair"), btn = f.querySelector("button[type=submit]"), msg = f.querySelector(".form-msg");
    msg.textContent = "";
    busy(btn, true, "Comprobando cuentas…");
    api("PUT", "api/admin/parejas/" + encodeURIComponent(card.dataset.id), readPairForm(f))
      .then(function (r) { afterSave(r, "Cambios guardados"); })
      .catch(function (err) { msg.textContent = err.message; busy(btn, false); });
  });

  pairs.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-act]");
    if (!btn || btn.tagName === "FORM") return;
    var card = btn.closest(".pair"), id = card.dataset.id;
    var p = state.parejas.filter(function (x) { return x.id === id; })[0];
    var base = "api/admin/parejas/" + encodeURIComponent(id);
    var req;

    if (btn.dataset.act === "del-pair") {
      if (!confirm("¿Borrar la pareja «" + p.nombre + "» y todas sus partidas? No se puede deshacer.")) return;
      req = api("DELETE", base).then(function (r) { afterSave(r, "Pareja borrada"); });
    } else if (btn.dataset.act === "add-game") {
      var win = btn.dataset.win === "1";
      req = api("POST", base + "/partidas", { win: win }).then(function (r) { afterSave(r, (win ? "Victoria" : "Derrota") + " añadida a " + p.nombre); });
    } else if (btn.dataset.act === "del-game") {
      if (!confirm("¿Quitar esta partida? Si venía de Riot no se volverá a contar.")) return;
      req = api("DELETE", base + "/partidas/" + encodeURIComponent(btn.dataset.game)).then(function (r) { afterSave(r, "Partida quitada"); });
    } else return;

    btn.disabled = true;
    req.catch(function (err) { toast(err.message, true); btn.disabled = false; });
  });

  // Mantiene el estado al día mientras el panel está abierto (la sincronización automática corre en el servidor)
  setInterval(function () {
    if ($("panel").hidden || document.hidden) return;
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest("#pairs, #newPairForm")) return;
    api("GET", "api/admin/estado").then(render).catch(function (e) { if (e.status === 401) show("login"); });
  }, 60000);

  boot();
})();
