/* Ranking de jugadores (rango + PRZPOINTS), podio, estadísticas y cuenta atrás.
 * Los datos vienen del servidor (/api/torneo). Si no hay servidor (p. ej. Live Server),
 * se usan los datos de ejemplo de js/data.js. */
(function () {
  var R = window.DDQRules;
  // Da el torneo por finalizado en la portada aunque no haya llegado la fecha de fin del panel de admin.
  // Para una edición nueva, ponlo a false: vuelve a mandar la fecha.
  var FINALIZADO = true;

  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    });
  }
  getJSON("api/torneo")
    .then(function (d) { start(d, true); })
    .catch(function () { start(window.DDQ, false); });

  function start(data, live) {
  var CFG = R.config(data.config.puntos);
  var TIER_COLOR = {
    "Hierro": "#8a7a72", "Bronce": "#b8794a", "Plata": "#a9b6c4", "Oro": "#e2b65c", "Platino": "#3fc2b2",
    "Esmeralda": "#34c77b", "Diamante": "#7b95ff", "Maestro": "#b867ff", "Gran Maestro": "#ff5468", "Aspirante": "#ffd86b"
  };
  var TIER_SHORT = { "Gran Maestro": "GM", "Aspirante": "AS", "Maestro": "M" };
  var PLACE_COLOR = ["#ffd86b", "#c9d3e0", "#d08a55"];

  var games = R.games, winrate = R.winrate;
  function rankLabel(t) { return t.division ? t.tier + " " + t.division : t.tier; }
  function short(t) { return TIER_SHORT[t.tier] || (t.tier[0] + ({ "IV": "4", "III": "3", "II": "2", "I": "1" })[t.division]); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function initial(name) {
    var m = String(name).match(/(\d+)$/);
    return m ? m[1] : String(name).charAt(0).toUpperCase();
  }
  function fmtPts(n) { return n.toLocaleString("es-ES"); }

  // Orden: rango y PRZPOINTS; empate -> % victorias; luego menos partidas
  var teams = data.jugadores.map(function (p) { return Object.assign({}, p, R.simulate(p.historial || p.partidas, CFG)); });
  teams.sort(R.compare(CFG));
  // Los descalificados van al final, sin puesto; ni podio ni líder cuentan con ellos
  var active = teams.filter(function (t) { return !t.descalificado; });
  active.forEach(function (t, i) { t.pos = i + 1; });
  teams = active.concat(teams.filter(function (t) { return t.descalificado; }));

  // Aviso bajo el título: datos de ejemplo o hora de la última sincronización con Riot
  var note = document.querySelector(".sample-note");
  if (live) {
    var when = data.sincronizado ? new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Madrid" }).format(new Date(data.sincronizado)) : null;
    note.textContent = teams.length
      ? "Las partidas se detectan solas cada " + (data.cadaMinutos || 10) + " min." + (when ? " Última actualización: " + when + "." : "")
      : "Todavía no hay jugadores inscritos.";
  }

  function emblem(t, lg) {
    return '<span class="emblem' + (lg ? " emblem--lg" : "") + '" style="--tc:' + TIER_COLOR[t.tier] + '" aria-hidden="true"><span>' + esc(short(t)) + "</span></span>";
  }
  function playerBadge(t) {
    var c = PLACE_COLOR[t.pos - 1] || "#e2b65c";
    // La foto de su canal de Twitch; sin canal (o si no carga), la inicial
    var foto = t.twitch && t.twitch.foto;
    var img = foto ? '<img class="emblem__foto" src="' + esc(foto) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : "";
    return '<span class="emblem emblem--player" style="--tc:' + c + '" aria-hidden="true"><span>' + esc(initial(t.nombre)) + "</span>" + img + "</span>";
  }
  // Con servidor, el nombre lleva a su perfil en el buscador de jugadores
  function profileLink(t, html) {
    return live && t.tag ? '<a class="player__link" href="jugadores.html?id=' + encodeURIComponent(t.riotId || t.nombre + t.tag) + '">' + html + "</a>" : html;
  }
  // Debajo del nombre: el Riot ID entero si el jugador tiene un nombre propio, o solo el tag
  function subName(t) {
    return t.riotId && t.riotId.slice(0, t.riotId.lastIndexOf("#")) !== t.nombre ? t.riotId : t.tag || "";
  }
  // Aviso de directo: lleva a su canal de Twitch
  function liveTag(t) {
    var tw = t.twitch;
    if (!tw || !tw.directo || t.descalificado) return "";
    var who = esc(t.nombre) + " está en directo" + (tw.espectadores ? " con " + tw.espectadores.toLocaleString("es-ES") + " espectadores" : "");
    return '<a class="live-tag" href="https://www.twitch.tv/' + encodeURIComponent(tw.canal) + '" target="_blank" rel="noopener" title="' + who + (tw.titulo ? ": " + esc(tw.titulo) : "") + '" aria-label="' + who + ' en Twitch">' +
      '<span class="live-tag__dot" aria-hidden="true"></span>En directo</a>';
  }
  var riskTag = '<span class="risk" title="Con 0 PRZPOINTS y ' + (CFG.derrotasParaBajar - 1) + ' derrotas seguidas: si pierde la siguiente, baja de división">Riesgo de bajar</span>';

  // Podio
  var crown = '<svg class="crown" viewBox="0 0 34 22" aria-hidden="true"><path d="M2 20 L4 6 L11 12 L17 2 L23 12 L30 6 L32 20 Z" fill="currentColor"/></svg>';
  var places = ["1.º", "2.º", "3.º"];
  function renderPodium() {
  document.getElementById("podium").innerHTML = active.slice(0, 3).map(function (t, i) {
    return '<article class="podium__card p' + (i + 1) + '" style="--tc:' + TIER_COLOR[t.tier] + '">' +
      (i === 0 ? crown : "") +
      emblem(t, true) +
      '<p class="podium__place">' + places[i] + " puesto</p>" +
      '<h3 class="podium__name">' + profileLink(t, esc(t.nombre)) + "</h3>" + liveTag(t) +
      '<p class="podium__members">' + esc(subName(t)) + "</p>" +
      '<p class="podium__rank">' + esc(rankLabel(t)) + " · " + fmtPts(t.pts) + " PRZPOINTS</p>" +
      '<p class="podium__lp">' + t.v + "V / " + t.d + "D · " + Math.round(winrate(t) * 100) + "% victorias</p>" +
      "</article>";
  }).join("");
  }
  renderPodium();

  // Tabla
  var body = document.getElementById("ladderBody");
  function trend(c) {
    if (c > 0) return '<span class="pos__trend up" title="Sube ' + c + '">▲' + c + "</span>";
    if (c < 0) return '<span class="pos__trend down" title="Baja ' + -c + '">▼' + -c + "</span>";
    return '<span class="pos__trend same" title="Sin cambios">–</span>';
  }
  function render(list) {
    body.innerHTML = list.map(function (t, i) {
      if (t.descalificado) {
        return '<tr class="is-dq" style="--i:' + i + '"><td class="c-pos"><div class="pos">–</div></td>' +
          '<td class="c-player"><div class="player">' + playerBadge(t) + '<div><div class="player__name">' + profileLink(t, esc(t.nombre)) + '</div><div class="player__tag">' + esc(subName(t)) + "</div></div></div></td>" +
          '<td colspan="5"><span class="dq-tag">Descalificado</span></td></tr>';
      }
      var wr = Math.round(winrate(t) * 100);
      var last = Array.from(t.ultimas).map(function (r) {
        var w = r === "V";
        return '<span class="' + (w ? "w" : "l") + '" title="' + (w ? "Victoria" : "Derrota") + '">' + (w ? "V" : "D") + "</span>";
      }).join("");
      return '<tr class="' + (t.pos === 1 ? "top1" : "") + '" style="--i:' + i + '">' +
        '<td class="c-pos"><div class="pos">' + t.pos + trend(t.cambio || 0) + "</div></td>" +
        '<td class="c-player"><div class="player">' + playerBadge(t) + '<div><div class="player__name">' + profileLink(t, esc(t.nombre)) + liveTag(t) + '</div><div class="player__tag">' + esc(subName(t)) + "</div></div></div></td>" +
        '<td class="c-rank"><div class="rank">' + emblem(t) + '<span class="rank__name" style="color:' + TIER_COLOR[t.tier] + '">' + esc(rankLabel(t)) + "</span></div></td>" +
        '<td class="c-lp"><span class="lp">' + fmtPts(t.pts) + "</span>" + (t.enRiesgo ? riskTag : "") + "</td>" +
        '<td class="c-wl"><span class="wl"><b>' + t.v + "</b> / <i>" + t.d + "</i></span></td>" +
        '<td class="c-wr"><div class="wr"><div class="wr__bar"><i style="width:' + wr + '%"></i></div><span class="wr__num">' + wr + "%</span></div></td>" +
        '<td class="c-last"><div class="last">' + last + "</div></td>" +
        "</tr>";
    }).join("");
    var empty = document.getElementById("emptyState");
    empty.textContent = teams.length ? "Ningún jugador coincide con la búsqueda." : "Todavía no hay jugadores inscritos.";
    empty.hidden = list.length > 0;
  }
  render(teams);

  // Busca por nombre o por Riot ID completo (Nombre#TAG)
  var searchInput = document.getElementById("searchInput");
  function renderFiltered() {
    var q = searchInput.value.trim().toLowerCase();
    render(teams.filter(function (t) {
      return !q || (t.nombre + (t.tag || "") + " " + (t.riotId || "")).toLowerCase().indexOf(q) !== -1;
    }));
  }
  searchInput.addEventListener("input", renderFiltered);

  // Directos de Twitch: se miran cada minuto sin recargar la página
  if (live) setInterval(function () {
    if (document.hidden) return;
    getJSON("api/torneo").then(function (d) {
      var byId = {}, changed = false;
      d.jugadores.forEach(function (p) { byId[p.riotId] = p.twitch || null; });
      teams.forEach(function (t) {
        var tw = byId.hasOwnProperty(t.riotId) ? byId[t.riotId] : t.twitch;
        if (JSON.stringify(tw) !== JSON.stringify(t.twitch || null)) { t.twitch = tw; changed = true; }
      });
      if (changed) { renderPodium(); renderFiltered(); }
    }).catch(function () {});
  }, 60000);

  // Estadísticas
  var start = new Date(data.config.inicio), end = new Date(data.config.fin);
  function isDone() { return FINALIZADO || new Date() >= end; }
  var totalDays = Math.round((end - start) / 86400000);
  var leader = active[0];
  document.getElementById("statPlayers").textContent = active.length;
  document.getElementById("statDays").textContent = totalDays + " días";
  document.getElementById("statLeader").textContent = leader ? leader.nombre : "-";
  document.getElementById("statGames").textContent = teams.reduce(function (s, t) { return s + games(t); }, 0).toLocaleString("es-ES");
  document.getElementById("heroLead").textContent = "Durante " + totalDays + " días, cada jugador sube por su cuenta con sus clasificatorias, empezando desde Hierro IV. Cada victoria suma +" + CFG.victoria + " PRZPOINTS y cada derrota resta " + Math.abs(CFG.derrota) + ", pero las " + CFG.placements + " primeras partidas son placements: +" + CFG.victoriaPlacement + " por victoria y la derrota no quita nada. Cuando el reloj llegue a cero, quien esté más alto se lleva el título.";


  var fmt = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Madrid" });
  var hour = new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" });
  document.getElementById("clockDates").textContent = "Del " + fmt.format(start) + " a las " + hour.format(start) + " al " + fmt.format(end) + " a las " + hour.format(end) + " (hora de España)";

  // Cuenta atrás
  var label = document.getElementById("clockLabel");
  var pill = document.getElementById("statusPill");
  var bar = document.getElementById("progressBar");
  var units = {};
  document.querySelectorAll("[data-unit]").forEach(function (el) { units[el.dataset.unit] = el; });
  function pad(n) { return String(n).padStart(2, "0"); }
  function setUnit(k, n) {
    var el = units[k], v = pad(n);
    if (el.textContent === v) return;
    el.textContent = v;
    el.classList.remove("tick");
    void el.offsetWidth;
    el.classList.add("tick");
  }
  function update() {
    var now = new Date();
    var target, state;
    if (isDone()) { target = now; state = "done"; }
    else if (now < start) { target = start; state = "soon"; }
    else { target = end; state = "live"; }
    var diff = Math.max(0, target - now);
    setUnit("d", Math.floor(diff / 86400000));
    setUnit("h", Math.floor(diff / 3600000) % 24);
    setUnit("m", Math.floor(diff / 60000) % 60);
    setUnit("s", Math.floor(diff / 1000) % 60);
    label.textContent = state === "soon" ? "El reto empieza en" : state === "live" ? "El reto termina en" : "El torneo ha finalizado";
    pill.className = "status-pill" + (state === "live" ? " is-live" : state === "done" ? " is-done" : "");
    pill.lastElementChild.textContent = state === "soon" ? "Próximamente" : state === "live" ? "En curso" : "Finalizado";
    var pct = state === "soon" ? 0 : state === "done" ? 100 : ((now - start) / (end - start)) * 100;
    bar.style.width = pct.toFixed(2) + "%";
  }
  update();
  setInterval(update, 1000);

  // Textos de la portada con el torneo ya finalizado
  if (isDone()) {
    document.getElementById("heroLead").textContent = "El torneo ya ha finalizado. Cada jugador ha subido por su cuenta con sus clasificatorias, empezando desde Hierro IV. Aquí tienes la clasificación y los mejores momentos.";
    document.getElementById("rankingEyebrow").textContent = "Clasificación final";
    document.getElementById("statLeaderLabel").textContent = "Primer puesto";
    if (new Date() < end) document.getElementById("clockDates").hidden = true; // la fecha de fin prevista ya no vale
    if (live && teams.length) note.textContent = "El torneo ya ha finalizado." + (when ? " Última actualización: " + when + "." : "");
  }

  // Escalonado de entrada del hero
  document.querySelectorAll(".hero__stage > *").forEach(function (el, i) { el.style.setProperty("--d", i); });

  // Cinta de anuncios (se duplica para que el bucle no tenga corte)
  var dayFmt = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "long", timeZone: "Europe/Madrid" });
  var items = [
    "Torneo de solos",
    isDone() ? "El torneo ha finalizado" : "Del " + dayFmt.format(start) + " al " + dayFmt.format(end),
    "Victoria +" + CFG.victoria + " PRZPOINTS",
    "Derrota " + CFG.derrota + " PRZPOINTS",
    "Placements: " + CFG.placements + " primeras partidas, +" + CFG.victoriaPlacement + " por victoria y 0 por derrota",
    active.length + (active.length === 1 ? " aspirante al trono" : " aspirantes al trono"),
    "Edición II",
    "Todos empiezan en Hierro IV",
    "Cada uno a lo suyo · Sin smurfs"
  ];
  var half = items.concat(items).map(function (t) { return "<span>" + esc(t) + "</span>"; }).join("");
  document.getElementById("ticker").innerHTML = half + half;

  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var hero = document.getElementById("hero");

  // El escudo se inclina siguiendo al puntero
  var crestEl = document.getElementById("crest");
  if (!reduce && window.matchMedia("(hover: hover)").matches) {
    hero.addEventListener("pointermove", function (e) {
      var r = crestEl.getBoundingClientRect();
      var mx = (e.clientX - (r.left + r.width / 2)) / innerWidth * 2;
      var my = (e.clientY - (r.top + r.height / 2)) / innerHeight * 2;
      crestEl.style.setProperty("--mx", Math.max(-1, Math.min(1, mx)).toFixed(3));
      crestEl.style.setProperty("--my", Math.max(-1, Math.min(1, my)).toFixed(3));
    });
    hero.addEventListener("pointerleave", function () {
      crestEl.style.setProperty("--mx", 0);
      crestEl.style.setProperty("--my", 0);
    });
  }

  // Brasas del hero (solo se animan mientras el hero está a la vista)
  var cv = document.getElementById("heroEmbers");
  if (!reduce && cv.getContext) {
    var cx = cv.getContext("2d"), embers = [], running = false, frame = 0, W = 0, H = 0;
    var size = function () {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = hero.clientWidth; H = hero.clientHeight;
      cv.width = W * dpr; cv.height = H * dpr;
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    var make = function (fresh) {
      var sp = 0.25 + Math.random() * 0.7;
      return {
        x: Math.random() * W, y: fresh ? Math.random() * H : H + 10,
        vx: (Math.random() - 0.5) * 0.3, vy: -sp,
        r: Math.random() * 1.8 + 0.4, life: 0, max: 300 + Math.random() * 300,
        hue: Math.random() < 0.8 ? 40 : 188
      };
    };
    var loop = function () {
      if (!running) return;
      cx.clearRect(0, 0, W, H);
      cx.globalCompositeOperation = "lighter";
      var target = Math.min(90, Math.floor(W * H / 14000));
      while (embers.length < target) embers.push(make(embers.length < target && frame === 0));
      for (var i = embers.length - 1; i >= 0; i--) {
        var p = embers[i];
        p.life++;
        p.x += p.vx + Math.sin((p.life + i * 7) * 0.02) * 0.3;
        p.y += p.vy;
        var t = p.life / p.max;
        if (t >= 1 || p.y < -10) { embers.splice(i, 1); continue; }
        var a = Math.sin(t * Math.PI) * 0.8;
        var g = cx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5);
        g.addColorStop(0, "hsla(" + p.hue + ",95%,75%," + a + ")");
        g.addColorStop(1, "hsla(" + p.hue + ",95%,55%,0)");
        cx.fillStyle = g;
        cx.beginPath();
        cx.arc(p.x, p.y, p.r * 5, 0, Math.PI * 2);
        cx.fill();
      }
      frame++;
      requestAnimationFrame(loop);
    };
    size();
    window.addEventListener("resize", size);
    new IntersectionObserver(function (entries) {
      var vis = entries[0].isIntersecting;
      if (vis && !running) { running = true; loop(); }
      else if (!vis) running = false;
    }).observe(hero);
  }

  document.getElementById("replayIntro").addEventListener("click", function () {
    if (window.DDQIntro) window.DDQIntro.play();
  });
  }
})();
