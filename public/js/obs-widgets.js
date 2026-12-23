/* Widgets de OBS de rango (obs-rango.html#k=CLAVE_OBS) y de ranking (obs-ranking.html, o con #k= para resaltar
   al jugador). Leen /api/torneo cada minuto y calculan la clasificación con js/rules.js, igual que la web. */
(function () {
  var R = window.DDQRules, box = document.getElementById("widget");
  var tipo = document.body.dataset.widget;
  var KEY = new URLSearchParams(location.hash.slice(1)).get("k") || "";
  var TIER_COLOR = {
    "Hierro": "#8a7a72", "Bronce": "#b8794a", "Plata": "#a9b6c4", "Oro": "#e2b65c", "Platino": "#3fc2b2",
    "Esmeralda": "#34c77b", "Diamante": "#7b95ff", "Maestro": "#b867ff", "Gran Maestro": "#ff5468", "Aspirante": "#ffd86b"
  };
  var TIER_SHORT = { "Gran Maestro": "GM", "Aspirante": "AS", "Maestro": "M" };
  var riotId = null; // del jugador del enlace, si lo hay

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function rankLabel(t) { return t.division ? t.tier + " " + t.division : t.tier; }
  function short(t) { return TIER_SHORT[t.tier] || (t.tier[0] + ({ "IV": "4", "III": "3", "II": "2", "I": "1" })[t.division]); }
  function emblem(t) { return '<span class="emblem" style="--tc:' + TIER_COLOR[t.tier] + '"><span>' + esc(short(t)) + "</span></span>"; }
  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) { var e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  function show(html) { if (box._html !== html) box.innerHTML = box._html = html; }
  function message(text) { show('<p class="panel msg">' + esc(text) + "</p>"); }

  function standings(data) {
    var cfg = R.config(data.config.puntos);
    var list = data.jugadores.filter(function (p) { return !p.descalificado; }).map(function (p) { return Object.assign({}, p, R.simulate(p.historial || p.partidas, cfg)); });
    list.sort(R.compare(cfg));
    list.forEach(function (t, i) { t.pos = i + 1; });
    return { list: list, cfg: cfg };
  }
  var isMe = function (t) { return riotId && t.riotId && t.riotId.toLowerCase() === riotId.toLowerCase(); };

  function renderRango(data) {
    var s = standings(data), t = s.list.filter(isMe)[0];
    if (!t) { message(data.jugadores.some(function (p) { return p.descalificado && isMe(p); }) ? "Descalificado" : "Este jugador ya no está en el torneo."); return; }
    var games = t.v + t.d, wr = games ? Math.round(t.v / games * 100) : 0;
    var fill = t.division ? Math.min(100, t.pts / s.cfg.porDivision * 100) : 100;
    show('<section class="panel card" style="--tc:' + TIER_COLOR[t.tier] + '">' + emblem(t) +
      '<div class="card__body">' +
        '<div class="card__top"><h1 class="card__name">' + esc(t.nombre) + '</h1><span class="card__pos">#' + t.pos + " de " + s.list.length + "</span></div>" +
        '<p class="card__rank" style="color:' + TIER_COLOR[t.tier] + '">' + esc(rankLabel(t)) + " · " + t.pts + " PRZPOINTS</p>" +
        '<div class="bar"><i style="width:' + fill + '%"></i></div>' +
        '<p class="card__stats"><span><b class="w">' + t.v + 'V</b> / <b class="l">' + t.d + "D</b></span><span>" + wr + "% victorias</span>" +
          '<span class="dots">' + Array.from(t.ultimas).map(function (r) { return '<i class="' + (r === "V" ? "v" : "d") + '"></i>'; }).join("") + "</span></p>" +
      "</div></section>");
  }

  function renderRanking(data) {
    var s = standings(data);
    var max = Math.max(1, Math.min(20, Number(new URLSearchParams(location.search).get("top")) || 10));
    if (!s.list.length) { message("Todavía no hay jugadores inscritos."); return; }
    show('<section class="panel board"><h1>DownQChallenge<small>Ranking</small></h1><ol>' +
      s.list.slice(0, max).map(function (t) {
        return '<li class="row' + (isMe(t) ? " is-me" : "") + '"><span class="row__pos">' + t.pos + "</span>" + emblem(t) +
          '<span class="row__name">' + esc(t.nombre) + "</span>" +
          '<span class="row__pts">' + t.pts + "<small>PTS</small></span>" +
          '<span class="row__wl"><span class="w">' + t.v + '</span>/<span class="l">' + t.d + "</span></span></li>";
      }).join("") + "</ol></section>");
  }

  function load() {
    // Con clave se vuelve a preguntar de quién es: el admin puede haberle cambiado la cuenta de Riot
    var quien = KEY ? getJSON("api/serf/obs?k=" + encodeURIComponent(KEY)).then(function (d) { riotId = d.riotId; }, function () {}) : Promise.resolve();
    quien.then(function () { return getJSON("api/torneo"); }).then(tipo === "rango" ? renderRango : renderRanking)
      .catch(function () { if (!box._html) message("Conectando con el torneo…"); });
  }

  function start() {
    load();
    setInterval(load, 60000);
  }

  if (!KEY) {
    if (tipo === "rango") message("Falta tu enlace personal. Cópialo de la página «Widgets OBS».");
    else start();
    return;
  }
  // Con clave: de quién es el widget
  getJSON("api/serf/obs?k=" + encodeURIComponent(KEY)).then(function (d) {
    riotId = d.riotId;
    start();
  }).catch(function (e) {
    if (e.status === 403) message("Este enlace ya no vale. Cópialo otra vez de la página «Widgets OBS».");
    else { message("Conectando con el torneo…"); setTimeout(function () { location.reload(); }, 15000); }
  });
})();
