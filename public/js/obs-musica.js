/* Widget de OBS «Qué suena» (DownQMusic): obs-musica.html#k=CLAVE_OBS.
   Pide /api/musica/ahora cada 2 s; lo que suena lo manda el DownQ Client del jugador (o la app DownQMusic de Linux).
   Opciones en la parte de después de #, junto a k:  hide=paused (se oculta al pausar) · art=0 (sin portada)
   · progress=0 (sin barra) · demo=1 (canción inventada si no suena nada: para la vista previa de la web). */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var opts = new URLSearchParams(location.hash.slice(1));
  var KEY = opts.get("k") || "";
  var hidePaused = opts.get("hide") === "paused";
  var demo = opts.get("demo") === "1";
  var card = $("music");
  if (opts.get("art") === "0") card.classList.add("no-art");
  if (opts.get("progress") === "0") card.classList.add("no-progress");

  var ACCENT = { spotify: "#1ed760", ytmusic: "#ff4e6a", youtube: "#ff4e6a", other: "#5fd4e6" };
  var DEMO = { source: "ytmusic", sourceLabel: "YouTube Music", status: "Playing", title: "Aquí sale la canción que suena",
    artist: "Elige tu música en el DownQ Client", artUrl: "", length: 200, position: 64 };

  var track = null, receivedAt = 0, lastKey = "", demoStart = performance.now();

  function message(text) {
    $("msg").textContent = text;
    $("msg").hidden = !text;
    if (text) card.classList.add("is-hidden");
  }
  function fmt(s) {
    s = Math.max(0, Math.floor(s || 0));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  // Si el texto no cabe, se desplaza en bucle (dos copias seguidas)
  function marquee(el, text) {
    var box = el.parentElement;
    el.textContent = text;
    box.classList.remove("scroll");
    requestAnimationFrame(function () {
      var single = el.scrollWidth;
      if (single - box.clientWidth <= 2) return;
      el.textContent = text + "\u00a0".repeat(8) + text;
      var shift = el.scrollWidth - single;
      box.style.setProperty("--shift", -shift + "px");
      box.style.setProperty("--dur", Math.max(8, shift / 35) + "s");
      box.classList.add("scroll");
    });
  }

  function render(t) {
    if (!t || (hidePaused && t.status !== "Playing")) { card.classList.add("is-hidden"); return; }
    card.classList.remove("is-hidden");
    card.classList.toggle("is-paused", t.status !== "Playing");
    var key = t.source + "|" + t.title + "|" + t.artist + "|" + t.artUrl;
    if (key !== lastKey) {
      lastKey = key;
      card.style.setProperty("--accent", ACCENT[t.source] || ACCENT.other);
      $("src").textContent = t.sourceLabel || "Música";
      marquee($("title"), t.title);
      marquee($("artist"), t.artist || t.album || "");
      var img = $("art");
      card.classList.toggle("no-cover", !t.artUrl);
      if (t.artUrl) {
        img.style.opacity = 0;
        img.onload = function () { img.style.opacity = 1; };
        img.src = t.artUrl;
        $("blur").style.backgroundImage = 'url("' + t.artUrl.replace(/["\\]/g, "") + '")';
      } else {
        img.removeAttribute("src");
        $("blur").style.backgroundImage = "none";
      }
      card.classList.remove("is-swap"); void card.offsetWidth; card.classList.add("is-swap");
    }
    $("state").textContent = t.status === "Playing" ? "" : " · En pausa";
  }

  function tick() {
    var t = track, pos;
    if (!t) return;
    if (t === DEMO) pos = (t.position + (performance.now() - demoStart) / 1000) % t.length;
    else pos = t.position + (t.status === "Playing" ? (performance.now() - receivedAt) / 1000 : 0);
    var len = t.length || 0;
    if (len) pos = Math.min(pos, len);
    $("cur").textContent = fmt(pos);
    $("len").textContent = len ? fmt(len) : "--:--";
    $("fill").style.width = len ? (pos / len * 100).toFixed(2) + "%" : "0%";
  }

  function poll() {
    fetch("api/musica/ahora?k=" + encodeURIComponent(KEY), { cache: "no-store" }).then(function (r) {
      if (r.status === 403) { message("Este enlace ya no vale. Cópialo otra vez de la página «Widgets OBS»."); return null; }
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json().then(function (d) {
        message("");
        track = d.track || (demo ? DEMO : null);
        receivedAt = performance.now();
        render(track);
        tick();
      });
    }).catch(function () {
      // Sin conexión: se mantiene lo último un rato y, si no vuelve, se oculta
      if (performance.now() - receivedAt > 15000) { track = null; render(null); }
    });
  }

  if (!KEY) { message("Falta tu enlace personal. Cópialo de la página «Widgets OBS»."); return; }
  poll();
  setInterval(poll, 2000);
  setInterval(tick, 250);
})();
