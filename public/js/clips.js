/* Apartado «Clips» de la portada: los clips que crea solo el bot DownQClipper en los directos de los jugadores.
   El servidor los trae del bot (clipper.js) y los da en /api/clips. Se enseña la miniatura de Twitch y, al pulsar,
   el reproductor oficial de Twitch (cargar todos los reproductores de golpe haría la página muy lenta).
   Twitch exige que el reproductor diga en qué web está (parent), y que la web vaya por HTTPS o sea localhost. */
(function () {
  var grid = document.getElementById("clipsGrid");
  if (!grid) return;
  var empty = document.getElementById("clipsEmpty"), tools = document.getElementById("clipsTools");
  var more = document.getElementById("clipsMore"), select = document.getElementById("clipsPlayer");
  var tabs = Array.prototype.slice.call(document.querySelectorAll(".clips__tab"));

  var POR_PAGINA = 9, CADA_MS = 90e3;
  var clips = [], orden = "recientes", jugador = "", visibles = POR_PAGINA;
  var fmtDate = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" });

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function dur(s) { s = Math.round(s || 0); return s ? Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") : ""; }

  function list() {
    var l = clips.filter(function (c) { return !jugador || c.canal === jugador; });
    if (orden === "top") l = l.slice().sort(function (a, b) { return b.score - a.score || (a.publicado < b.publicado ? 1 : -1); });
    return l;
  }

  function card(c) {
    var thumb = c.miniatura ? ' style="background-image:url(&quot;' + esc(c.miniatura) + '&quot;)"' : "";
    var meta = '<a href="https://www.twitch.tv/' + esc(c.canal) + '" target="_blank" rel="noopener">' + esc(c.jugador) + "</a>" +
      (c.motivo ? " · " + esc(c.motivo) : "") + " · " + esc(fmtDate.format(new Date(c.publicado)));
    return '<article class="clip">' +
      '<div class="clip__media" data-clip="' + esc(c.twitchClipId) + '">' +
        '<button type="button" class="clip__play"' + thumb + ' aria-label="Ver el clip: ' + esc(c.titulo) + '">' +
          '<span class="clip__play-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z"/></svg></span>' +
          '<span class="clip__badge clip__badge--score" title="Puntuación de DownQClipper: cuánto explotó el chat">' + Math.round(c.score) + " HYPE</span>" +
          (c.duracion ? '<span class="clip__badge clip__badge--time">' + dur(c.duracion) + "</span>" : "") +
        "</button>" +
      "</div>" +
      '<div class="clip__body">' +
        (c.avatar ? '<img class="clip__avatar" src="' + esc(c.avatar) + '" alt="" loading="lazy" width="36" height="36" onerror="this.remove()">' : "") +
        '<div class="clip__text"><p class="clip__title">' + esc(c.titulo) + '</p><p class="clip__meta">' + meta + "</p></div>" +
      "</div>" +
    "</article>";
  }

  function render() {
    var l = list();
    grid.innerHTML = l.slice(0, visibles).map(card).join("");
    more.hidden = l.length <= visibles;
    empty.hidden = l.length > 0;
    empty.textContent = clips.length
      ? "Este jugador todavía no tiene clips."
      : "Todavía no hay clips. Aquí irán las mejores jugadas (y los peores fails) del torneo.";
    tools.hidden = clips.length === 0;
  }

  function fillPlayers() {
    var seen = {}, opts = [];
    clips.forEach(function (c) { if (!seen[c.canal]) { seen[c.canal] = 1; opts.push(c); } });
    opts.sort(function (a, b) { return a.jugador.localeCompare(b.jugador, "es"); });
    if (jugador && !seen[jugador]) jugador = "";
    select.innerHTML = '<option value="">Todos los jugadores</option>' + opts.map(function (c) {
      return '<option value="' + esc(c.canal) + '"' + (c.canal === jugador ? " selected" : "") + ">" + esc(c.jugador) + "</option>";
    }).join("");
  }

  // Al pulsar la miniatura se cambia por el reproductor de Twitch
  grid.addEventListener("click", function (e) {
    var btn = e.target.closest(".clip__play");
    if (!btn) return;
    var box = btn.parentNode, id = box.getAttribute("data-clip");
    if (!location.hostname) { window.open("https://clips.twitch.tv/" + encodeURIComponent(id), "_blank", "noopener"); return; }
    var src = "https://clips.twitch.tv/embed?clip=" + encodeURIComponent(id) + "&parent=" + encodeURIComponent(location.hostname) + "&autoplay=true";
    box.innerHTML = '<iframe src="' + esc(src) + '" title="' + esc(btn.getAttribute("aria-label")) + '" allowfullscreen allow="autoplay; fullscreen"></iframe>';
  });

  tabs.forEach(function (t) {
    t.addEventListener("click", function () {
      orden = t.getAttribute("data-orden");
      tabs.forEach(function (x) { x.setAttribute("aria-pressed", String(x === t)); });
      visibles = POR_PAGINA;
      render();
    });
  });
  select.addEventListener("change", function () { jugador = select.value; visibles = POR_PAGINA; render(); });
  more.addEventListener("click", function () { visibles += POR_PAGINA; render(); });

  var firma = "";
  function load() {
    return fetch("api/clips", { headers: { Accept: "application/json" } })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) {
        var nuevos = Array.isArray(d.clips) ? d.clips : [];
        var f = nuevos.map(function (c) { return c.id + ":" + c.score; }).join(",");
        if (f === firma) return;
        // No se vuelve a pintar mientras alguien ve un clip: se le cortaría el vídeo
        if (firma && grid.querySelector("iframe")) return;
        firma = f; clips = nuevos;
        fillPlayers();
        render();
      })
      .catch(function () { if (!firma) render(); }); // sin servidor: el aviso de «todavía no hay clips»
  }
  load();
  setInterval(function () { if (!document.hidden) load(); }, CADA_MS);
})();

/* Resúmenes de la portada que se sirven desde la propia web: se enseñan solo si el vídeo sigue guardado */
(function () {
  var figs = document.querySelectorAll("[data-recop]");
  if (!figs.length) return;
  fetch("api/recopilatorios").then(function (r) { return r.ok ? r.json() : { dias: [] }; }).then(function (d) {
    figs.forEach(function (f) { f.hidden = d.dias.indexOf(f.getAttribute("data-recop")) === -1; });
  }).catch(function () {});
})();
