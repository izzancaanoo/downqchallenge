/* Intro animada: letras, runa, partículas y salida con destello. */
(function () {
  var intro = document.getElementById("intro");
  if (!intro) return;
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var canvas = document.getElementById("embers");
  var ctx = canvas.getContext("2d");
  var particles = [];
  var raf = 0;
  var timers = [];

  // ---- música ----
  var music = window.DDQMusic;
  var soundBtn = document.getElementById("soundToggle");
  var soundLabel = document.getElementById("soundLabel");
  var blocked = false;
  function syncSound() {
    var off = music.isMuted();
    soundBtn.classList.toggle("is-muted", off);
    soundBtn.classList.toggle("is-blocked", blocked && !off);
    soundBtn.setAttribute("aria-pressed", String(!off));
    soundBtn.setAttribute("aria-label", blocked && !off ? "Activar música" : off ? "Activar música" : "Silenciar música");
    soundLabel.textContent = blocked && !off ? "Activar sonido" : "Música";
  }
  function setBlocked(b) { blocked = b; if (music) syncSound(); }
  if (!music) { soundBtn.hidden = true; }
  else {
    syncSound();
    soundBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      if (blocked || !music.isRunning()) { music.setMuted(false); music.unlock(); blocked = false; }
      else music.setMuted(!music.isMuted());
      syncSound();
    });
    // cualquier clic en la intro desbloquea el audio si el navegador lo frenó
    intro.addEventListener("pointerdown", function (e) {
      if (blocked && !soundBtn.contains(e.target)) music.unlock().then(function () { setBlocked(false); });
    });
  }

  // Partir el texto en letras con un índice global para el escalonado
  function split() {
    var groups = intro.querySelectorAll("[data-split]");
    var titleIndex = 0;
    groups.forEach(function (el) {
      var text = el.dataset.text || el.textContent;
      el.dataset.text = text;
      el.setAttribute("aria-label", text);
      el.textContent = "";
      var inTitle = !!el.closest(".intro__title");
      Array.from(text).forEach(function (c, i) {
        var s = document.createElement("span");
        s.className = "ch";
        s.setAttribute("aria-hidden", "true");
        s.textContent = c;
        s.style.setProperty("--i", inTitle ? titleIndex++ : i);
        el.appendChild(s);
      });
    });
  }

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function spawn(burst) {
    var cx = innerWidth / 2, cy = innerHeight / 2;
    var a = Math.random() * Math.PI * 2;
    var speed = burst ? 2 + Math.random() * 6 : 0.2 + Math.random() * 0.6;
    return {
      x: burst ? cx : Math.random() * innerWidth,
      y: burst ? cy : innerHeight + Math.random() * 60,
      vx: burst ? Math.cos(a) * speed : (Math.random() - 0.5) * 0.4,
      vy: burst ? Math.sin(a) * speed : -speed - 0.4,
      r: Math.random() * 2.2 + 0.4,
      life: 0,
      max: burst ? 60 + Math.random() * 50 : 220 + Math.random() * 200,
      hue: Math.random() < 0.78 ? 40 : 188
    };
  }

  function tick() {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.globalCompositeOperation = "lighter";
    var target = Math.min(160, Math.floor(innerWidth * innerHeight / 9000));
    while (particles.length < target) particles.push(spawn(false));
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.life++;
      p.x += p.vx + Math.sin((p.life + i) * 0.03) * 0.25;
      p.y += p.vy;
      p.vx *= 0.995;
      var t = p.life / p.max;
      if (t >= 1) { particles.splice(i, 1); continue; }
      var alpha = Math.sin(t * Math.PI) * 0.9;
      var g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 6);
      g.addColorStop(0, "hsla(" + p.hue + ",95%,75%," + alpha + ")");
      g.addColorStop(1, "hsla(" + p.hue + ",95%,55%,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * 6, 0, Math.PI * 2);
      ctx.fill();
    }
    raf = requestAnimationFrame(tick);
  }

  function burst() {
    for (var i = 0; i < 140; i++) particles.push(spawn(true));
  }

  var ended = false;
  function end() {
    if (ended) return;
    ended = true;
    timers.forEach(clearTimeout);
    if (!reduce) burst();
    if (music) music.impact();
    intro.classList.add("is-leaving");
    document.body.classList.remove("intro-active");
    document.body.classList.add("revealed");
    // Para quien quiera hacer algo al acabar la intro (por ejemplo, js/descargar-app.js)
    document.dispatchEvent(new CustomEvent("ddq:intro-terminada"));
    setTimeout(function () {
      cancelAnimationFrame(raf);
      intro.hidden = true;
    }, 1300);
  }

  function play() {
    ended = false;
    timers.forEach(clearTimeout);
    timers = [];
    particles = [];
    document.body.classList.remove("revealed");
    document.body.classList.add("intro-active");
    intro.hidden = false;
    intro.classList.remove("is-leaving");
    split();
    // reiniciar animaciones CSS
    var animated = intro.querySelectorAll("svg, svg *, .intro__beam, .intro__tag");
    animated.forEach(function (el) { el.style.animation = "none"; });
    void intro.offsetWidth;
    animated.forEach(function (el) { el.style.animation = ""; });
    if (!reduce) {
      resize();
      cancelAnimationFrame(raf);
      tick();
    }
    if (music) {
      setBlocked(false);
      music.start(function () { setBlocked(true); });
    }
    timers.push(setTimeout(end, reduce ? 1400 : 4600));
    window.scrollTo(0, 0);
  }

  window.addEventListener("resize", function () { if (!ended && !reduce) resize(); });
  document.getElementById("skipIntro").addEventListener("click", end);
  window.addEventListener("keydown", function (e) { if (!ended && (e.key === "Escape" || e.key === "Enter" || e.key === " ")) { e.preventDefault(); end(); } });

  window.DDQIntro = { play: play, end: end };
  play();
})();
