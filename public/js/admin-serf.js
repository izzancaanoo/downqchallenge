/* Sección SERF SHELLS del panel de admin. Se refresca aparte para no pisar lo que se edita en las parejas. */
window.AdminSerf = (function () {
  var $ = function (id) { return document.getElementById(id); };
  var esc = Serf.esc, tools = null, timer = null, state = null;
  var dirty = false, edits = 0; // castigos con cambios sin guardar; «edits» detecta si se escribe mientras se guarda

  // Cada petición lleva un número: una respuesta vieja nunca tapa a otra más nueva
  var sent = 0, drawn = 0;
  function call(method, path, body) {
    var n = ++sent;
    return tools.api(method, "api/admin/serf" + path, body).then(function (s) {
      if (n > drawn) { drawn = n; render(s); }
      return s;
    });
  }
  function refresh() {
    if (document.hidden) return;
    call("GET", "").catch(function (e) { if (e.status === 401 && timer) tools.expired(); });
  }
  function act(method, path, body, ok) {
    return call(method, path, body).then(function () { if (ok) tools.toast(ok); }, function (e) { tools.toast(e.message, true); refresh(); });
  }

  function start(on, t) {
    tools = t;
    clearInterval(timer);
    timer = null;
    if (!on) return;
    $("sfLocal").hidden = ["localhost", "127.0.0.1", "[::1]"].indexOf(location.hostname) === -1;
    timer = setInterval(refresh, 5000);
    refresh();
  }

  function btn(act, id, label, cls) {
    return '<button type="button" class="' + (cls || "link-btn") + '" data-act="' + act + '" data-id="' + esc(id) + '" data-f="' + act + esc(id) + '">' + label + "</button>";
  }

  function render(s) {
    state = s;
    $("sfActivo").checked = s.activo;
    $("sfAudio").checked = s.audio;

    Serf.setHTML($("sfPlayers"), s.parejas.length ? s.parejas.map(function (p) {
      return '<div class="sf__pair"><h4>' + esc(p.nombre) + "</h4>" + p.jugadores.map(function (j) {
        return '<div class="sf__player">' +
          '<div class="sf__who"><b>' + esc(j.riotId) + '</b><small class="' + (j.obsConectado ? "ok" : "") + '">' + (j.obsConectado ? "OBS conectado" : "OBS sin conectar") + "</small></div>" +
          '<div class="sf__step" role="group" aria-label="SERF SHELLS de ' + esc(j.riotId) + '">' +
            btn("menos", j.id, '<span aria-label="Quitar una">−</span>', "sf__pm") + "<output>" + j.shells + "</output>" +
            btn("mas", j.id, '<span aria-label="Dar una">+</span>', "sf__pm") + "</div>" +
          '<div class="sf__links">' + btn("personal", j.id, "Copiar enlace personal") + btn("obs", j.id, "Copiar enlace de OBS") +
            btn("probar", j.id, "Probar OBS") + btn("enlaces", j.id, "Cambiar enlaces") + "</div>" +
        "</div>";
      }).join("") + "</div>";
    }).join("") : '<p class="hint">Añade parejas para poder darles SERF SHELLS.</p>');

    Serf.setHTML($("sfThrows"), s.lanzamientos.length ? s.lanzamientos.map(function (l) {
      return "<li><div><p><b>" + esc(l.de) + "</b> (" + esc(l.dePareja) + ") a <b>" + esc(l.a) + "</b></p>" +
        "<p><b>" + esc(l.castigo.nombre) + "</b>: " + esc(l.castigo.detalle) + "</p>" +
        '<small>' + esc(Serf.date(l.fecha)) + " · Visto en " + l.vistos + " de " + l.total + " OBS · " + (l.cumplido ? '<span class="ok">Cumplido</span>' : "Pendiente") + "</small>" +
        (l.audio ? '<audio controls preload="none" src="api/serf/audio/' + esc(l.id) + '"></audio>' : "") + "</div>" +
        '<div class="sf__links">' + btn("cumplido", l.id, l.cumplido ? "Marcar pendiente" : "Marcar cumplido") +
          (l.audio ? btn("sin-audio", l.id, "Borrar audio") : "") + btn("anular", l.id, "Anular") + "</div></li>";
    }).join("") : '<li class="hint">Todavía no se ha lanzado ninguna.</li>');

    if (!dirty) renderPrizes(s.castigos);
    $("sfAdd").disabled = $("sfPrizeRows").children.length >= s.maxCastigos;
  }

  /* ---------- Castigos ---------- */

  function prizeRow(c) {
    return '<div class="sf__prize">' +
      '<label class="field"><span>Nombre</span><input name="nombre" maxlength="22" required value="' + esc(c.nombre) + '"></label>' +
      '<label class="field"><span>Qué tienen que hacer</span><input name="detalle" maxlength="140" value="' + esc(c.detalle) + '"></label>' +
      '<button type="button" class="link-btn" data-act="quitar">Quitar</button></div>';
  }
  function renderPrizes(list) { Serf.setHTML($("sfPrizeRows"), list.map(prizeRow).join("")); }
  function setDirty(on) {
    dirty = on;
    if (on) edits++;
    $("sfDirty").hidden = !on;
    if (on) $("sfPrizeRows")._html = null; // lo que hay en pantalla ya no coincide con lo último pintado
    $("sfAdd").disabled = $("sfPrizeRows").children.length >= state.maxCastigos;
  }
  $("sfPrizes").addEventListener("input", function () { setDirty(true); });
  $("sfAdd").addEventListener("click", function () {
    $("sfPrizeRows").insertAdjacentHTML("beforeend", prizeRow({ nombre: "", detalle: "" }));
    setDirty(true);
    $("sfPrizeRows").lastElementChild.querySelector("input").focus();
  });
  $("sfPrizeRows").addEventListener("click", function (e) {
    if (!e.target.closest("[data-act=quitar]")) return;
    e.target.closest(".sf__prize").remove();
    setDirty(true);
  });
  $("sfPrizes").addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = e.target.querySelector(".form-msg"), save = e.target.querySelector("[type=submit]");
    var list = Array.prototype.map.call($("sfPrizeRows").children, function (row) {
      return { nombre: row.querySelector("[name=nombre]").value, detalle: row.querySelector("[name=detalle]").value };
    });
    msg.textContent = "";
    save.disabled = true;
    var version = edits;
    call("PUT", "/castigos", { castigos: list }).then(function (r) {
      if (version === edits) { setDirty(false); renderPrizes(r.castigos); }
      tools.toast("Castigos guardados");
    }, function (err) {
      msg.textContent = err.message;
    }).finally(function () { save.disabled = false; });
  });

  /* ---------- Botones ---------- */

  $("sfActivo").addEventListener("change", function () { act("PUT", "/config", { activo: this.checked }, this.checked ? "Lanzamientos activados" : "Lanzamientos pausados"); });
  $("sfAudio").addEventListener("change", function () { act("PUT", "/config", { audio: this.checked }, this.checked ? "Mensajes de voz activados" : "Mensajes de voz desactivados"); });

  $("sfPlayers").addEventListener("click", function (e) {
    var b = e.target.closest("[data-act]");
    if (!b) return;
    var id = b.dataset.id, base = "/jugadores/" + id, j;
    state.parejas.forEach(function (p) { p.jugadores.forEach(function (x) { if (x.id === id) j = x; }); });
    if (!j) return;
    var copy = function (page, key, what) {
      Serf.copy(Serf.link(page, key)).then(function () { tools.toast(what + " de " + j.riotId + " copiado"); }, function (err) { tools.toast(err.message, true); });
    };
    switch (b.dataset.act) {
      case "mas": act("POST", base + "/shells", { cambio: 1 }); break;
      case "menos": act("POST", base + "/shells", { cambio: -1 }); break;
      case "personal": copy("serf-shells.html", j.claveJugador, "Enlace personal"); break;
      case "obs": copy("obs.html", j.claveObs, "Enlace de OBS"); break;
      case "probar": act("POST", base + "/probar", {}, "Prueba enviada al OBS de " + j.riotId); break;
      case "enlaces":
        if (confirm("¿Cambiar los dos enlaces de " + j.riotId + "? Los actuales dejarán de funcionar y tendrá que poner el nuevo en OBS.")) {
          act("POST", base + "/enlaces", {}, "Enlaces cambiados: mándale el nuevo enlace personal");
        }
    }
  });

  $("sfThrows").addEventListener("click", function (e) {
    var b = e.target.closest("[data-act]");
    if (!b) return;
    var l = state.lanzamientos.filter(function (x) { return x.id === b.dataset.id; })[0];
    if (!l) return;
    var base = "/lanzamientos/" + l.id;
    if (b.dataset.act === "cumplido") act("PUT", base, { cumplido: !l.cumplido });
    else if (b.dataset.act === "sin-audio") {
      if (confirm("¿Borrar el mensaje de voz de " + l.de + "?")) act("DELETE", base + "/audio", {}, "Audio borrado");
    } else if (confirm("¿Anular este lanzamiento? " + l.de + " recuperará su SERF SHELL.")) {
      act("DELETE", base, {}, "Lanzamiento anulado");
    }
  });

  return { start: start };
})();
