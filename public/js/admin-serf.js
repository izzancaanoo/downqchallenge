/* Sección SERF SHELLS del panel de admin. Se refresca aparte para no pisar lo que se edita en los jugadores. */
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

    Serf.setHTML($("sfPlayers"), s.jugadores.length ? s.jugadores.map(function (j) {
      var n = j.obsConectados;
      return '<div class="sf__pair"><div class="sf__top">' +
          '<div class="sf__who"><h4>' + esc(j.nombre) + '</h4><small class="' + (n ? "ok" : "") + '">' +
            (!n ? "OBS sin conectar" : n === 1 ? "1 OBS conectado" : n + " OBS conectados") + "</small></div>" +
          '<div class="sf__step" role="group" aria-label="SERF SHELLS de ' + esc(j.nombre) + '">' +
            btn("menos", j.id, '<span aria-label="Quitar una">−</span>', "sf__pm") + "<output>" + j.shells + "</output>" +
            btn("mas", j.id, '<span aria-label="Dar una">+</span>', "sf__pm") + "</div>" +
          '<div class="sf__links">' + btn("obs", j.id, "Copiar enlace de OBS") + btn("probar", j.id, "Probar OBS") +
            btn("enlace-obs", j.id, "Cambiar enlace de OBS") + "</div>" +
        "</div>" +
        '<div class="sf__player"><b>Castigos activos</b>' +
          '<ul class="sf__active">' + (j.castigos.length ? j.castigos.map(function (c) {
            return '<li title="' + esc(c.detalle + (c.auto ? " · Se quita solo cuando lo cumpla" : "")) + '"><span>' + esc(c.nombre) +
              (c.auto ? ' <small class="ok">' + (c.progreso ? c.progreso + " · " : "") + "auto</small>" : "") + "</span>" +
              btn("quitar", c.id, '<span aria-label="Quitar ' + esc(c.nombre) + " a " + esc(j.nombre) + '">Quitar</span>') + "</li>";
          }).join("") : '<li class="sf__none">Sin castigos</li>') + "</ul>" +
          '<div class="sf__links">' + btn("personal", j.id, "Copiar enlace personal") + btn("enlace", j.id, "Cambiar enlace personal") + "</div>" +
        "</div></div>";
    }).join("") : '<p class="hint">Añade jugadores para poder darles SERF SHELLS.</p>');

    Serf.setHTML($("sfThrows"), s.lanzamientos.length ? s.lanzamientos.map(function (l) {
      return "<li><div><p><b>" + esc(l.de) + "</b> a <b>" + esc(l.a) + "</b></p>" +
        "<p><b>" + esc(l.castigo.nombre) + "</b>: " + esc(l.castigo.detalle) + "</p>" +
        '<small>' + esc(Serf.date(l.fecha)) + " · " + (l.vistos ? "Ya ha salido en OBS" : "Aún no ha salido en OBS") + " · " + (l.activo ? "Activo" : '<span class="ok">Terminado</span>') + "</small>" +
        (l.audio ? '<audio controls preload="none" src="api/serf/audio/' + esc(l.id) + '"></audio>' : "") + "</div>" +
        '<div class="sf__links">' + (l.activo || l.reactivable ? btn("estado", l.id, l.activo ? "Terminar castigo" : "Reactivar castigo") : "") +
          (l.audio ? btn("sin-audio", l.id, "Borrar audio") : "") + btn("anular", l.id, "Anular") + "</div></li>";
    }).join("") : '<li class="hint">Todavía no se ha lanzado ninguna.</li>');

    renderGive(s);
    renderBorrut(s.borrut, s.jugadores);
    if (!dirty) renderPrizes(s.castigos);
    $("sfAdd").disabled = $("sfPrizeRows").children.length >= s.maxCastigos;
  }

  /* ---------- Dar un castigo ---------- */

  var give = $("sfGive");
  // Al refrescar se mantiene lo elegido. Si ya no existe, vuelve a «Elige…»: nunca salta a otra persona
  function setOptions(select, html) {
    var value = select.value;
    if (select._html === html) return;
    select.innerHTML = select._html = html;
    select.value = value;
    if (select.selectedIndex < 0) select.value = "";
  }
  function renderGive(s) {
    setOptions(give.para, '<option value="">Elige…</option>' + s.jugadores.map(function (j) {
      return '<option value="' + esc(j.id) + '">' + esc(j.nombre) + "</option>";
    }).join(""));
    setOptions(give.castigo, '<option value="">Elige…</option>' + s.castigos.map(function (c) {
      return '<option value="' + esc(c.id) + '">' + esc(c.nombre) + "</option>";
    }).join("") + '<option value="otro">Otro…</option>');
    customFields();
  }
  function customFields() {
    var on = give.castigo.value === "otro";
    $("sfCustom").hidden = !on;
    give.nombre.required = on;
  }
  give.castigo.addEventListener("change", customFields);
  give.addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = give.querySelector(".form-msg"), send = give.querySelector("[type=submit]");
    var who = give.para.value, name = give.para.selectedOptions[0].textContent;
    var c = give.castigo.value === "otro" ? { nombre: give.nombre.value, detalle: give.detalle.value }
      : state.castigos.filter(function (x) { return x.id === give.castigo.value; })[0];
    if (!c) return;
    msg.textContent = "";
    send.disabled = true;
    call("POST", "/activos", { jugador: who, nombre: c.nombre, detalle: c.detalle }).then(function () {
      give.reset();
      customFields();
      tools.toast("Castigo dado: " + c.nombre + " · " + name);
    }, function (err) { msg.textContent = err.message; }).finally(function () { send.disabled = false; });
  });

  /* ---------- Castigos de la ruleta ---------- */

  function prizeRow(c) {
    return '<div class="sf__prize">' +
      '<label class="field"><span>Nombre</span><input name="nombre" maxlength="22" required value="' + esc(c.nombre) + '"></label>' +
      '<label class="field"><span>Qué tiene que hacer</span><input name="detalle" maxlength="140" value="' + esc(c.detalle) + '"></label>' +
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

  /* ---------- BORRUT SHELL ---------- */

  var bs = $("bsForm"), bsDirty = false, bsEdits = 0;
  function bsRow(c) { return prizeRow(c).replace('class="sf__prize"', 'class="sf__prize bs__row"'); }
  function renderBorrut(b, jugadores) {
    var l = b.lanzada;
    $("bsState").innerHTML = l
      ? "<b>Ya lanzada</b> a " + esc(l.a) + " el " + esc(Serf.date(l.fecha)) + " · " + esc(l.resultado) + (l.vista ? "" : " · aún no ha salido en su OBS")
      : '<b class="ok">Disponible</b> · la lanzará ' + esc(b.lanzador);
    setOptions(bs.probarPara, '<option value="">Elige…</option>' + jugadores.map(function (j) {
      return '<option value="' + esc(j.id) + '">' + esc(j.nombre) + "</option>";
    }).join(""));
    if (bsDirty) return;
    bs.lanzador.value = b.lanzador;
    bs.puntos.value = b.puntos;
    bs.premioNombre.value = b.premio.nombre;
    bs.premioDetalle.value = b.premio.detalle;
    Serf.setHTML($("bsRows"), b.castigos.map(bsRow).join(""));
    $("bsAdd").disabled = b.castigos.length >= b.max;
  }
  function setBsDirty(on) {
    bsDirty = on;
    if (on) bsEdits++;
    $("bsDirty").hidden = !on;
    if (on) $("bsRows")._html = null;
    $("bsAdd").disabled = $("bsRows").children.length >= state.borrut.max;
  }
  bs.addEventListener("input", function (e) { if (e.target.name !== "probarPara") setBsDirty(true); });
  $("bsAdd").addEventListener("click", function () {
    $("bsRows").insertAdjacentHTML("beforeend", bsRow({ nombre: "", detalle: "" }));
    setBsDirty(true);
    $("bsRows").lastElementChild.querySelector("input").focus();
  });
  $("bsRows").addEventListener("click", function (e) {
    if (!e.target.closest("[data-act=quitar]")) return;
    e.target.closest(".sf__prize").remove();
    setBsDirty(true);
  });
  bs.addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = bs.querySelector(".form-msg"), save = bs.querySelector("[type=submit]"), version = bsEdits;
    msg.textContent = "";
    save.disabled = true;
    call("PUT", "/borrut", {
      lanzador: bs.lanzador.value, puntos: Number(bs.puntos.value),
      premio: { nombre: bs.premioNombre.value, detalle: bs.premioDetalle.value },
      castigos: Array.prototype.map.call($("bsRows").children, function (row) {
        return { nombre: row.querySelector("[name=nombre]").value, detalle: row.querySelector("[name=detalle]").value };
      })
    }).then(function (r) {
      if (version === bsEdits) { setBsDirty(false); renderBorrut(r.borrut, r.jugadores); }
      tools.toast("BORRUT SHELL guardada");
    }, function (err) { msg.textContent = err.message; }).finally(function () { save.disabled = false; });
  });
  $("bsCopy").addEventListener("click", function () {
    Serf.copy(Serf.link("borrut.html", state.borrut.clave)).then(function () { tools.toast("Enlace de la BORRUT SHELL copiado"); }, function (err) { tools.toast(err.message, true); });
  });
  $("bsNewLink").addEventListener("click", function () {
    if (confirm("¿Cambiar el enlace de la BORRUT SHELL? El actual dejará de funcionar y tendrás que mandar el nuevo.")) act("POST", "/borrut/enlace", {}, "Enlace cambiado: copia y manda el nuevo");
  });
  $("bsTest").addEventListener("click", function () {
    var who = bs.probarPara.value;
    if (!who) { tools.toast("Elige a qué jugador le envías la prueba", true); return; }
    act("POST", "/borrut/probar", { jugador: who }, "Prueba de la BORRUT SHELL enviada");
  });

  /* ---------- Botones ---------- */

  $("sfActivo").addEventListener("change", function () { act("PUT", "/config", { activo: this.checked }, this.checked ? "Lanzamientos activados" : "Lanzamientos pausados"); });
  $("sfAudio").addEventListener("change", function () { act("PUT", "/config", { audio: this.checked }, this.checked ? "Mensajes de voz activados" : "Mensajes de voz desactivados"); });

  $("sfPlayers").addEventListener("click", function (e) {
    var b = e.target.closest("[data-act]");
    if (!b) return;
    var id = b.dataset.id;
    var j = state.jugadores.filter(function (x) { return x.id === id; })[0];
    var copy = function (page, key, what) {
      Serf.copy(Serf.link(page, key)).then(function () { tools.toast(what + " copiado"); }, function (err) { tools.toast(err.message, true); });
    };
    var what = b.dataset.act;
    if (what === "quitar") act("DELETE", "/activos/" + id, {}, "Castigo quitado");
    else if (j) {
      var base = "/jugadores/" + id;
      if (what === "mas") act("POST", base + "/shells", { cambio: 1 });
      else if (what === "menos") act("POST", base + "/shells", { cambio: -1 });
      else if (what === "obs") copy("obs.html", j.claveObs, "Enlace de OBS de " + j.nombre);
      else if (what === "probar") act("POST", base + "/probar", {}, "Prueba enviada a " + j.nombre);
      else if (what === "enlace-obs" && confirm("¿Cambiar el enlace de OBS de " + j.nombre + "? El actual dejará de funcionar y tendrá que poner el nuevo en OBS.")) {
        act("POST", base + "/enlace-obs", {}, "Enlace de OBS cambiado");
      }
      else if (what === "personal") copy("serf-shells.html", j.claveJugador, "Enlace personal de " + j.nombre);
      else if (what === "enlace" && confirm("¿Cambiar el enlace personal de " + j.nombre + "? Por seguridad también cambiará su enlace de OBS, y tendrá que poner el nuevo.")) {
        act("POST", base + "/enlace", {}, "Enlaces cambiados: manda a " + j.nombre + " su nuevo enlace personal");
      }
    }
  });

  $("sfThrows").addEventListener("click", function (e) {
    var b = e.target.closest("[data-act]");
    if (!b) return;
    var l = state.lanzamientos.filter(function (x) { return x.id === b.dataset.id; })[0];
    if (!l) return;
    var base = "/lanzamientos/" + l.id;
    if (b.dataset.act === "estado") act("PUT", base, { activo: !l.activo }, l.activo ? "Castigo terminado" : "Castigo reactivado para " + l.a);
    else if (b.dataset.act === "sin-audio") {
      if (confirm("¿Borrar el mensaje de voz de " + l.de + "?")) act("DELETE", base + "/audio", {}, "Audio borrado");
    } else if (confirm(l.borrut ? "¿Anular la BORRUT SHELL? Volverá a estar disponible y se quitará lo que dio (castigo o premio)."
      : "¿Anular este lanzamiento? " + l.de + " recuperará su SERF SHELL y el castigo se quitará.")) {
      act("DELETE", base, {}, "Lanzamiento anulado");
    }
  });

  return { start: start };
})();
