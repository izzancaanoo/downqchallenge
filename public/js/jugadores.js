/* Buscador de jugadores: perfil, PRZPOINTS, historial, runas y builds. Datos de /api/jugador (server.js)
 * e imágenes de Data Dragon, el repositorio oficial de recursos de Riot. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var DDRAGON = "https://ddragon.leagueoflegends.com";
  var DD = { v: null, champs: {}, items: {}, spells: {}, runes: {}, styles: {} };

  var TIER_COLOR = {
    "Hierro": "#8a7a72", "Bronce": "#b8794a", "Plata": "#a9b6c4", "Oro": "#e2b65c", "Platino": "#3fc2b2",
    "Esmeralda": "#34c77b", "Diamante": "#7b95ff", "Maestro": "#b867ff", "Gran Maestro": "#ff5468", "Aspirante": "#ffd86b"
  };
  var TIER_SHORT = { "Gran Maestro": "GM", "Aspirante": "AS", "Maestro": "M" };
  var LOL_TIER = {
    IRON: "Hierro", BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino", EMERALD: "Esmeralda",
    DIAMOND: "Diamante", MASTER: "Maestro", GRANDMASTER: "Gran Maestro", CHALLENGER: "Aspirante"
  };
  var QUEUES = {
    420: "Clasificatoria Solo/Duo", 440: "Clasificatoria Flexible", 400: "Normal (reclutamiento)", 430: "Normal (a ciegas)",
    490: "Partida rápida", 450: "ARAM", 700: "Clash", 720: "Clash ARAM", 900: "URF", 1900: "URF", 1700: "Arena", 1710: "Arena",
    830: "Cooperativo contra IA", 840: "Cooperativo contra IA", 850: "Cooperativo contra IA", 870: "Cooperativo contra IA",
    880: "Cooperativo contra IA", 890: "Cooperativo contra IA", 0: "Personalizada"
  };
  // Fragmentos de runa: no vienen en runesReforged.json
  var SHARDS = {
    5001: ["Vida escalable", "StatModsHealthScalingIcon"], 5002: ["Armadura", "StatModsArmorIcon"],
    5003: ["Resistencia mágica", "StatModsMagicResIcon"], 5005: ["Velocidad de ataque", "StatModsAttackSpeedIcon"],
    5007: ["Aceleración de habilidades", "StatModsCDRScalingIcon"], 5008: ["Fuerza adaptable", "StatModsAdaptiveForceIcon"],
    5010: ["Velocidad de movimiento", "StatModsMovementSpeedIcon"], 5011: ["Vida", "StatModsHealthPlusIcon"],
    5013: ["Tenacidad y resistencia a ralentizaciones", "StatModsTenacityIcon"]
  };

  var state = { id: null, filtro: "todas", partidas: [], hayMas: false, perfil: null, champ: null };

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || "Error " + r.status); e.status = r.status; throw e; }
        return d;
      });
    });
  }
  function profileUrl(riotId) { return "jugadores.html?id=" + encodeURIComponent(riotId); }

  /* ---------- Data Dragon ---------- */

  function loadDD() {
    return fetch(DDRAGON + "/api/versions.json").then(function (r) { return r.json(); }).then(function (versions) {
      DD.v = versions[0];
      var base = DDRAGON + "/cdn/" + DD.v + "/data/es_ES/";
      return Promise.all(["champion", "item", "summoner", "runesReforged"].map(function (f) {
        return fetch(base + f + ".json").then(function (r) { return r.json(); });
      }));
    }).then(function (d) {
      Object.keys(d[0].data).forEach(function (k) { var c = d[0].data[k]; DD.champs[c.key] = { id: c.id, name: c.name }; });
      DD.items = d[1].data;
      Object.keys(d[2].data).forEach(function (k) { var s = d[2].data[k]; DD.spells[s.key] = { id: s.id, name: s.name }; });
      d[3].forEach(function (st) {
        DD.styles[st.id] = { name: st.name, icon: st.icon };
        st.slots.forEach(function (slot) { slot.runes.forEach(function (r) { DD.runes[r.id] = { name: r.name, icon: r.icon }; }); });
      });
    }).catch(function () { /* sin Data Dragon se ven nombres en vez de iconos */ });
  }

  function img(src, alt, cls, title) {
    if (!src) return '<span class="ph ' + (cls || "") + '" title="' + esc(title || alt) + '"></span>';
    return '<img class="' + (cls || "") + '" src="' + esc(src) + '" alt="' + esc(alt) + '" title="' + esc(title || alt) + '" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement(\'span\'),{className:this.className+\' ph\',title:this.title}))">';
  }
  function champImg(id, name, cls) {
    var c = DD.champs[id];
    var label = c ? c.name : name;
    return img(DD.v ? DDRAGON + "/cdn/" + DD.v + "/img/champion/" + (c ? c.id : name) + ".png" : null, label, cls || "ic", label);
  }
  function champName(id, name) { return DD.champs[id] ? DD.champs[id].name : name; }
  function itemImg(id) {
    if (!id) return '<span class="ic ic--item ic--empty"></span>';
    var it = DD.items[id];
    return img(DD.v ? DDRAGON + "/cdn/" + DD.v + "/img/item/" + id + ".png" : null, it ? it.name : "Objeto " + id, "ic ic--item", it ? it.name : "Objeto " + id);
  }
  function spellImg(id) {
    var s = DD.spells[id];
    return img(s && DD.v ? DDRAGON + "/cdn/" + DD.v + "/img/spell/" + s.id + ".png" : null, s ? s.name : "Hechizo", "ic ic--spell", s ? s.name : "Hechizo");
  }
  function runeImg(id, cls) {
    var r = DD.runes[id] || DD.styles[id];
    if (r) return img(DDRAGON + "/cdn/img/" + r.icon, r.name, "ic " + (cls || "ic--rune"), r.name);
    var sh = SHARDS[id];
    if (sh) return img(DDRAGON + "/cdn/img/perk-images/StatMods/" + sh[1] + ".png", sh[0], "ic ic--shard", sh[0]);
    return '<span class="ic ph ' + (cls || "ic--rune") + '"></span>';
  }

  /* ---------- Utilidades ---------- */

  var rtf = new Intl.RelativeTimeFormat("es-ES", { numeric: "auto" });
  function ago(ts) {
    var s = (ts - Date.now()) / 1000, a = Math.abs(s);
    if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
    if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
    if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
    return new Date(ts).toLocaleDateString("es-ES");
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function dur(sec) { return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0"); }
  function kdaRatio(k, d, a) { return d ? ((k + a) / d).toFixed(2) : "Perfecto"; }
  function num(n) { return (n || 0).toLocaleString("es-ES"); }
  function rankLabel(tier, div) { return div ? tier + " " + div : tier; }
  function short(tier, div) { return TIER_SHORT[tier] || (tier[0] + ({ "IV": "4", "III": "3", "II": "2", "I": "1" })[div]); }
  function emblem(tier, div, lg) {
    return '<span class="emblem' + (lg ? " emblem--lg" : "") + '" style="--tc:' + (TIER_COLOR[tier] || "#e2b65c") + '" aria-hidden="true"><span>' + esc(short(tier, div)) + "</span></span>";
  }
  function deltaText(t) {
    if (!t) return "";
    var cls = t.delta > 0 ? "up" : t.delta < 0 ? "down" : "flat";
    var txt = (t.delta > 0 ? "+" : "") + t.delta + " PRZPOINTS";
    var extra = t.sube ? " · Sube a " + rankLabel(t.tier, t.division) : t.baja ? " · Baja a " + rankLabel(t.tier, t.division) : "";
    if (t.placement) extra += " · Placement";
    if (t.aegis) extra += " · AEGIS";
    var title = t.aegis ? "Partida del torneo con AEGIS: la victoria da el doble y la derrota no quita"
      : t.placement ? "Placement: de las primeras partidas del torneo, la victoria da más y la derrota no quita"
      : "Partida del torneo";
    return '<span class="prz prz--' + cls + '" title="' + title + '">' + esc(txt + extra) + "</span>";
  }

  /* ---------- Directorio ---------- */

  function loadDirectory() {
    getJSON("api/jugadores").then(function (d) {
      $("playerList").innerHTML = d.jugadores.map(function (j) { return '<option value="' + esc(j.riotId) + '">' + esc(j.nombre) + " · " + (j.descalificado ? "descalificado" : j.puesto + ".º del torneo") + "</option>"; }).join("");
      $("dirList").innerHTML = d.jugadores.length ? d.jugadores.map(function (j) {
        var gn = j.riotId.slice(0, j.riotId.lastIndexOf("#"));
        var name = j.nombre || gn, tag = name === gn ? j.riotId.slice(j.riotId.lastIndexOf("#")) : j.riotId;
        var here = state.id && state.id.toLowerCase() === j.riotId.toLowerCase();
        return '<article class="card dir__pair' + (here ? " is-current" : "") + '" style="--tc:' + TIER_COLOR[j.tier] + '">' +
          '<a class="dir__top dir__link" href="' + profileUrl(j.riotId) + '"' + (here ? ' aria-current="page"' : "") + '><span class="dir__pos">' + (j.puesto || "–") + "</span>" + emblem(j.tier, j.division) +
          '<div><h3>' + esc(name) + " <em>" + esc(tag) + '</em></h3><p class="dir__rank">' + (j.descalificado ? "Descalificado" : esc(rankLabel(j.tier, j.division)) + " · " + j.pts + " PRZPOINTS") + "</p></div></a>" +
          "</article>";
      }).join("") : '<p class="empty card">Todavía no hay jugadores inscritos.</p>';
      $("directory").hidden = false;
    }).catch(function () {
      notice("El servidor del torneo está apagado. Arráncalo desde VS Code con <b>F5</b>, o con <code>node server.js</code>, y recarga esta página.");
    });
  }

  function notice(html, bad) {
    var n = $("notice");
    n.innerHTML = html;
    n.className = "notice" + (bad === false ? "" : " notice--error");
    n.hidden = !html;
  }

  /* ---------- Perfil ---------- */

  function search(riotId, filtro, push) {
    riotId = String(riotId || "").trim().replace(/\s*#\s*/, "#");
    if (!/^[^#]{3,16}#[A-Za-z0-9]{2,5}$/.test(riotId)) {
      notice("«" + esc(riotId) + "» no es un Riot ID válido. Escríbelo así: <b>Nombre#TAG</b>.");
      return;
    }
    state.id = riotId;
    state.filtro = filtro || "todas";
    state.partidas = [];
    state.champ = null;
    $("riotId").value = riotId;
    if (push) history.pushState(null, "", profileUrl(riotId) + (state.filtro !== "todas" ? "&filtro=" + state.filtro : ""));
    document.title = riotId + " · DownQChallenge";
    notice("");
    load(0);
  }

  function load(inicio) {
    var loader = $("loader"), more = $("moreBtn");
    loader.hidden = false;
    more.disabled = true;
    if (!inicio) { $("profile").hidden = true; }
    var url = "api/jugador?id=" + encodeURIComponent(state.id) + "&filtro=" + state.filtro + "&inicio=" + inicio;
    Promise.all([getJSON(url), ddReady]).then(function (r) {
      var d = r[0];
      state.perfil = d;
      state.partidas = inicio ? state.partidas.concat(d.partidas) : d.partidas;
      state.hayMas = d.hayMas;
      if (!inicio) renderHead(d);
      renderMatches();
      renderChamps();
      $("profile").hidden = false;
    }).catch(function (e) {
      notice(esc(e.message));
      if (!inicio) $("profile").hidden = true;
    }).finally(function () {
      loader.hidden = true;
      more.disabled = false;
    });
  }

  function renderHead(d) {
    var c = d.cuenta, t = d.torneo;
    var icon = c.icono != null && DD.v ? DDRAGON + "/cdn/" + DD.v + "/img/profileicon/" + c.icono + ".png" : null;
    var tour = t
      ? '<div class="profile__tour" style="--tc:' + TIER_COLOR[t.tier] + '">' +
          emblem(t.tier, t.division, true) +
          "<div>" +
            '<p class="profile__label">Torneo · ' + (t.descalificado ? "Descalificado" : t.puesto + ".º de " + t.total) + "</p>" +
            '<p class="profile__tier">' + esc(rankLabel(t.tier, t.division)) + "</p>" +
            '<p class="profile__pts"><b>' + t.pts + "</b> PRZPOINTS</p>" +
            '<p class="profile__wl"><span class="w">' + t.v + "V</span> / <span class=\"l\">" + t.d + "D</span>" +
              (t.v + t.d ? " · " + Math.round(t.v / (t.v + t.d) * 100) + "%" : "") +
              (t.enRiesgo ? ' <span class="risk">Riesgo de bajar</span>' : "") + "</p>" +
          "</div>" +
        "</div>"
      : '<div class="profile__tour profile__tour--none"><p class="profile__label">No participa en el torneo</p></div>';
    $("profileHead").innerHTML =
      '<div class="profile__id">' +
        '<div class="profile__icon">' + img(icon, "Icono de invocador", "", "Icono de invocador") +
          (c.nivel != null ? '<span class="profile__lvl">' + c.nivel + "</span>" : "") + "</div>" +
        "<div>" +
          (d.apodo && d.apodo !== c.nombre
            ? '<h2 class="profile__name">' + esc(d.apodo) + '</h2><p class="profile__riot">' + esc(c.nombre) + " #" + esc(c.tag) + "</p>"
            : '<h2 class="profile__name">' + esc(c.nombre) + ' <span>#' + esc(c.tag) + "</span></h2>") +
        "</div>" +
      "</div>" + tour;

    var r = d.rangos;
    var rankRow = function (label, e) {
      if (!e) return '<div class="lolrank"><span class="lolrank__q">' + label + '</span><span class="lolrank__none">Sin clasificar</span></div>';
      var tier = LOL_TIER[e.tier] || e.tier;
      var apex = ["Maestro", "Gran Maestro", "Aspirante"].indexOf(tier) !== -1;
      return '<div class="lolrank" style="--tc:' + (TIER_COLOR[tier] || "#e2b65c") + '">' + emblem(tier, apex ? null : e.rank) +
        '<div><span class="lolrank__q">' + label + '</span><b class="lolrank__tier">' + esc(apex ? tier : tier + " " + e.rank) + "</b>" +
        '<span class="lolrank__lp">' + e.lp + " LP · " + e.v + "V " + e.d + "D · " + Math.round(e.v / Math.max(1, e.v + e.d) * 100) + "%</span></div></div>";
    };
    $("ranks").innerHTML = rankRow("Solo/Duo", r.solo) + rankRow("Flexible", r.flex);
    syncTabs();
  }

  function syncTabs() {
    Array.prototype.forEach.call($("tabs").children, function (b) {
      var on = b.dataset.filtro === state.filtro;
      b.setAttribute("aria-selected", on);
      b.classList.toggle("is-on", on);
      b.hidden = b.dataset.filtro === "torneo" && !(state.perfil && state.perfil.torneo);
    });
  }

  /* ---------- Historial ---------- */

  function renderMatches() {
    var list = state.partidas;
    $("matches").innerHTML = list.map(matchCard).join("");
    var none = $("noMatches");
    none.hidden = list.length > 0;
    none.textContent = state.filtro === "torneo" ? "Todavía no tiene partidas del torneo." : "No hay partidas recientes en esta cola.";
    $("moreBtn").hidden = !state.hayMas;
  }

  function playerLink(p) {
    var full = p.nombre + (p.tag ? "#" + p.tag : "");
    var label = '<span class="mt__name">' + esc(p.apodo || p.nombre) + "</span>";
    return p.inscrito && !p.yo ? '<a href="' + profileUrl(full) + '" title="' + esc(full) + '">' + label + "</a>" : '<span title="' + esc(full) + '">' + label + "</span>";
  }

  function matchCard(m, i) {
    var p = m.jugador;
    var cls = m.remake ? "is-remake" : m.win ? "is-win" : "is-loss";
    var result = m.remake ? "Repetición" : m.win ? "Victoria" : "Derrota";
    var mins = Math.max(1, m.duracion / 60);
    var teams = [100, 200].map(function (team) {
      return '<ul class="mt__team">' + m.participantes.filter(function (x) { return x.equipo === team; }).map(function (x) {
        return '<li class="' + (x.yo ? "is-me" : "") + '">' + champImg(x.campeonId, x.campeon, "ic ic--xs") + playerLink(x) + "</li>";
      }).join("") + "</ul>";
    }).join("");

    return '<article class="match ' + cls + '" data-i="' + i + '">' +
      '<div class="match__meta">' +
        '<b class="match__queue">' + esc(QUEUES[m.cola] || "Otra cola") + "</b>" +
        '<span title="' + esc(new Date(m.inicio).toLocaleString("es-ES")) + '">' + esc(ago(m.inicio)) + "</span>" +
        '<span class="match__res">' + result + " · " + dur(m.duracion) + "</span>" +
        deltaText(m.torneo) +
      "</div>" +
      '<div class="match__champ">' +
        '<div class="match__portrait">' + champImg(p.campeonId, p.campeon, "ic ic--champ") + '<span class="match__lvl">' + p.nivel + "</span></div>" +
        '<div class="match__pair">' + spellImg(p.hechizos[0]) + spellImg(p.hechizos[1]) + "</div>" +
        '<div class="match__pair">' + runeImg(p.runas.clave, "ic--key") + runeImg(p.runas.secundaria, "ic--style") + "</div>" +
      "</div>" +
      '<div class="match__kda">' +
        '<p class="kda"><b>' + p.k + '</b> / <b class="l">' + p.d + "</b> / <b>" + p.a + "</b></p>" +
        '<p class="kda__ratio">' + kdaRatio(p.k, p.d, p.a) + " KDA</p>" +
        '<p class="kda__kp">' + Math.round(m.kp * 100) + "% part. en muertes</p>" +
        (p.multi >= 2 ? '<span class="multi">' + ["", "", "Doble", "Triple", "Cuádruple", "Pentakill"][Math.min(p.multi, 5)] + (p.multi === 5 ? "" : " muerte") + "</span>" : "") +
      "</div>" +
      '<div class="match__stats">' +
        "<p>" + p.cs + " CS <span>(" + (p.cs / mins).toFixed(1) + ")</span></p>" +
        "<p>" + num(p.dano) + " <span>daño</span></p>" +
        "<p>" + p.vision + " <span>visión</span></p>" +
      "</div>" +
      '<div class="match__items">' + p.items.slice(0, 6).map(itemImg).join("") + '<span class="match__trinket">' + itemImg(p.items[6]) + "</span></div>" +
      '<div class="match__teams">' + teams + "</div>" +
      '<button type="button" class="match__toggle" aria-expanded="false" aria-label="Ver detalles de la partida"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
      '<div class="match__detail" hidden></div>' +
    "</article>";
  }

  function scoreboard(m) {
    var maxDmg = Math.max.apply(null, m.participantes.map(function (x) { return x.dano || 0; })) || 1;
    var mins = Math.max(1, m.duracion / 60);
    return m.equipos.map(function (t) {
      var rows = m.participantes.filter(function (x) { return x.equipo === t.id; }).map(function (x) {
        return '<tr class="' + (x.yo ? "is-me" : "") + '">' +
          '<td class="sb__who">' +
            '<div class="sb__champ">' + champImg(x.campeonId, x.campeon, "ic ic--sm") + '<span class="match__lvl">' + x.nivel + "</span></div>" +
            '<div class="sb__mini">' + spellImg(x.hechizos[0]) + spellImg(x.hechizos[1]) + "</div>" +
            '<div class="sb__mini">' + runeImg(x.runas.clave, "ic--key") + runeImg(x.runas.secundaria, "ic--style") + "</div>" +
            '<div class="sb__name">' + playerLink(x) + '<small>' + esc(champName(x.campeonId, x.campeon)) + "</small></div>" +
          "</td>" +
          '<td class="sb__kda"><b>' + x.k + "/" + x.d + "/" + x.a + "</b><small>" + kdaRatio(x.k, x.d, x.a) + "</small></td>" +
          '<td class="sb__dmg"><span>' + num(x.dano) + '</span><i style="width:' + Math.round((x.dano || 0) / maxDmg * 100) + '%"></i></td>' +
          '<td class="sb__cs">' + x.cs + "<small>" + (x.cs / mins).toFixed(1) + "/min</small></td>" +
          '<td class="sb__gold">' + num(x.oro) + "</td>" +
          '<td class="sb__items">' + x.items.map(itemImg).join("") + "</td>" +
        "</tr>";
      }).join("");
      return '<div class="sb">' +
        '<p class="sb__head ' + (t.win ? "w" : "l") + '"><b>' + (t.win ? "Victoria" : "Derrota") + "</b> · " + (t.id === 100 ? "Equipo azul" : "Equipo rojo") +
          '<span>' + [plural(t.kills, "muerte", "muertes"), plural(t.torres, "torre", "torres"), plural(t.dragones, "dragón", "dragones"), plural(t.barones, "barón", "barones")].join(" · ") + "</span></p>" +
        '<div class="sb__scroll"><table><thead><tr><th>Jugador</th><th>KDA</th><th>Daño</th><th>CS</th><th>Oro</th><th>Objetos</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
      "</div>";
    }).join("") + runePage(m.jugador);
  }

  function runePage(p) {
    var r = p.runas;
    var prim = r.todas.slice(0, 4), sec = r.todas.slice(4, 6);
    return '<div class="runepage"><p class="runepage__title">Runas de ' + esc(p.nombre) + "</p>" +
      '<div class="runepage__row">' + runeImg(r.principal, "ic--style") + prim.map(function (id, i) { return runeImg(id, i ? "ic--rune" : "ic--key"); }).join("") + "</div>" +
      '<div class="runepage__row">' + runeImg(r.secundaria, "ic--style") + sec.map(function (id) { return runeImg(id); }).join("") +
        '<span class="runepage__sep"></span>' + r.fragmentos.map(function (id) { return runeImg(id); }).join("") + "</div>" +
      '<p class="runepage__names">' + r.todas.map(function (id) { return DD.runes[id] ? esc(DD.runes[id].name) : ""; }).filter(Boolean).join(" · ") + "</p></div>";
  }

  $("matches").addEventListener("click", function (e) {
    var btn = e.target.closest(".match__toggle");
    if (!btn) return;
    var card = btn.closest(".match"), det = card.querySelector(".match__detail");
    var open = det.hidden;
    if (open && !det.innerHTML) det.innerHTML = scoreboard(state.partidas[Number(card.dataset.i)]);
    det.hidden = !open;
    btn.setAttribute("aria-expanded", open);
    card.classList.toggle("is-open", open);
  });

  /* ---------- Campeones y builds (de las partidas cargadas) ---------- */

  function isFinalItem(id) {
    var it = DD.items[id];
    if (!it) return false;
    if (it.tags && it.tags.indexOf("Boots") !== -1) return !it.into;
    return (!it.into || !it.into.length) && it.gold && it.gold.total >= 1600 && it.gold.purchasable !== false;
  }
  function isBoots(id) { var it = DD.items[id]; return it && it.tags && it.tags.indexOf("Boots") !== -1 && !it.into; }
  function top(counts, n) {
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, n);
  }

  function renderChamps() {
    var games = state.partidas.filter(function (m) { return !m.remake; });
    var by = {};
    games.forEach(function (m) {
      var p = m.jugador, c = by[p.campeonId] || (by[p.campeonId] = { id: p.campeonId, name: p.campeon, n: 0, w: 0, k: 0, d: 0, a: 0, cs: 0, min: 0, items: {}, boots: {}, pages: {}, spells: {} });
      c.n++; if (m.win) c.w++;
      c.k += p.k; c.d += p.d; c.a += p.a; c.cs += p.cs; c.min += m.duracion / 60;
      p.items.slice(0, 6).forEach(function (id) {
        if (isBoots(id)) c.boots[id] = (c.boots[id] || 0) + 1;
        else if (isFinalItem(id)) c.items[id] = (c.items[id] || 0) + 1;
      });
      var page = [p.runas.principal, p.runas.secundaria].concat(p.runas.todas, p.runas.fragmentos).join(",");
      c.pages[page] = (c.pages[page] || 0) + 1;
      var sp = p.hechizos.slice().sort().join(",");
      c.spells[sp] = (c.spells[sp] || 0) + 1;
    });
    var list = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.n - a.n || b.w - a.w; });
    $("champsHint").textContent = games.length
      ? "Calculado con las " + games.length + " partidas cargadas. Pulsa un campeón para ver su build."
      : "";
    if (!list.length) { $("champs").innerHTML = '<p class="hint">Sin partidas para calcular.</p>'; return; }
    if (state.champ == null || !by[state.champ]) state.champ = list[0].id;

    $("champs").innerHTML = list.slice(0, 7).map(function (c) {
      var wr = Math.round(c.w / c.n * 100);
      var open = String(c.id) === String(state.champ);
      var build = "";
      if (open) {
        var page = top(c.pages, 1)[0].split(",").map(Number);
        var spells = top(c.spells, 1)[0].split(",").map(Number);
        var items = top(c.items, 6).map(Number);
        var boots = top(c.boots, 1).map(Number);
        build = '<div class="build">' +
          '<p class="build__label">Objetos más usados</p>' +
          '<div class="build__row">' + (items.length || boots.length ? boots.concat(items).map(itemImg).join("") : '<span class="hint">Sin objetos completos todavía</span>') + "</div>" +
          '<p class="build__label">Hechizos</p><div class="build__row">' + spells.map(spellImg).join("") + "</div>" +
          '<p class="build__label">Página de runas habitual</p>' +
          '<div class="build__row">' + runeImg(page[0], "ic--style") + page.slice(2, 6).map(function (id, i) { return runeImg(id, i ? "ic--rune" : "ic--key"); }).join("") + "</div>" +
          '<div class="build__row">' + runeImg(page[1], "ic--style") + page.slice(6, 8).map(function (id) { return runeImg(id); }).join("") +
            '<span class="runepage__sep"></span>' + page.slice(8).map(function (id) { return runeImg(id); }).join("") + "</div>" +
        "</div>";
      }
      return '<div class="champ' + (open ? " is-open" : "") + '">' +
        '<button type="button" class="champ__row" data-champ="' + c.id + '" aria-expanded="' + open + '">' +
          champImg(c.id, c.name, "ic ic--sm") +
          '<span class="champ__name">' + esc(champName(c.id, c.name)) + "<small>" + (c.cs / Math.max(1, c.min)).toFixed(1) + " CS/min</small></span>" +
          '<span class="champ__kda">' + kdaRatio(c.k, c.d, c.a) + "<small>" + (c.k / c.n).toFixed(1) + "/" + (c.d / c.n).toFixed(1) + "/" + (c.a / c.n).toFixed(1) + "</small></span>" +
          '<span class="champ__wr' + (wr >= 60 ? " hot" : "") + '">' + wr + "%<small>" + c.n + (c.n === 1 ? " partida" : " partidas") + "</small></span>" +
        "</button>" + build +
      "</div>";
    }).join("");
  }

  $("champs").addEventListener("click", function (e) {
    var b = e.target.closest(".champ__row");
    if (!b) return;
    state.champ = String(state.champ) === b.dataset.champ ? -1 : b.dataset.champ;
    renderChamps();
  });

  /* ---------- Eventos ---------- */

  $("searchForm").addEventListener("submit", function (e) {
    e.preventDefault();
    search($("riotId").value, "todas", true);
  });
  $("tabs").addEventListener("click", function (e) {
    var b = e.target.closest("[data-filtro]");
    if (!b || b.dataset.filtro === state.filtro || !state.id) return;
    state.filtro = b.dataset.filtro;
    state.partidas = [];
    state.champ = null;
    history.replaceState(null, "", profileUrl(state.id) + (state.filtro !== "todas" ? "&filtro=" + state.filtro : ""));
    syncTabs();
    $("matches").innerHTML = "";
    load(0);
  });
  $("moreBtn").addEventListener("click", function () { load(state.partidas.length); });

  function fromUrl() {
    var q = new URLSearchParams(location.search);
    if (q.get("id")) search(q.get("id"), q.get("filtro") || "todas", false);
    else {
      state.id = null;
      $("profile").hidden = true;
      document.title = "Jugadores · DownQChallenge";
    }
    loadDirectory(); // la lista de inscritos y el autocompletado, también debajo de un perfil
  }
  window.addEventListener("popstate", fromUrl);

  var ddReady = loadDD();
  fromUrl();
})();
