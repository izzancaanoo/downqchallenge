/* Aviso «Llévate el DownQChallenge en el móvil»: sale en móviles y tablets al acabar la intro.
   - Android: Google Play, todavía no disponible («Disponible próximamente»).
   - iPhone/iPad: la app web de /app/, que se instala desde Safari con «Añadir a pantalla de inicio».
   Si se cierra, no vuelve a salir en 7 días (solo se guarda la fecha, nada personal). */
(function () {
  var ua = navigator.userAgent;
  // El iPad moderno dice ser un Mac: se distingue porque tiene pantalla táctil
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var android = /Android/i.test(ua);
  var tactil = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  var movil = ios || android || (tactil && /Mobi/i.test(ua));
  var instalada = navigator.standalone === true ||
    (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  if (!movil || instalada || typeof HTMLDialogElement !== "function") return;

  var CLAVE = "ddq-aviso-app";
  var SIETE_DIAS = 7 * 24 * 60 * 60 * 1000;
  function cerradaHacePoco() {
    try { return Date.now() - Number(localStorage.getItem(CLAVE) || 0) < SIETE_DIAS; } catch (e) { return false; }
  }
  function recordarCierre() {
    try { localStorage.setItem(CLAVE, String(Date.now())); } catch (e) { /* modo privado: no pasa nada */ }
  }
  if (cerradaHacePoco()) return;

  // En iOS solo Safari instala bien la app (Chrome, Firefox, Edge… usan otro nombre en el userAgent)
  var noSafari = ios && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);

  function opcionAndroid() {
    return '<li class="app-aviso__opcion">' +
      '<button type="button" class="btn app-aviso__proximamente" aria-disabled="true" aria-describedby="app-aviso-gp">' +
      '<span>Google Play</span><span class="app-aviso__etiqueta" id="app-aviso-gp">Disponible próximamente</span></button>' +
      '<p class="app-aviso__nota">Para Android.</p></li>';
  }
  function opcionIos() {
    return '<li class="app-aviso__opcion">' +
      '<a class="btn btn--gold app-aviso__instalar" href="/app/">Instalar en iPhone</a>' +
      '<p class="app-aviso__nota">Para iPhone y iPad:</p>' +
      '<ol class="app-aviso__pasos">' +
      '<li>Abre <b>/app/</b> en Safari (con este botón).</li>' +
      '<li>Toca <b>Compartir</b> (el cuadrado con la flecha hacia arriba).</li>' +
      '<li>Elige <b>«Añadir a pantalla de inicio»</b>.</li>' +
      '</ol>' +
      (noSafari ? '<p class="app-aviso__safari" role="note">Para instalarla, ábrela en Safari.</p>' : "") +
      '</li>';
  }

  var dialogo = document.createElement("dialog");
  dialogo.className = "app-aviso";
  dialogo.setAttribute("aria-labelledby", "app-aviso-titulo");
  dialogo.innerHTML =
    '<div class="app-aviso__caja">' +
    '<svg class="app-aviso__escudo" viewBox="0 0 320 352" aria-hidden="true"><use href="#ddq-crest"/></svg>' +
    '<h2 class="app-aviso__titulo" id="app-aviso-titulo">Llévate el DownQChallenge en el móvil</h2>' +
    '<ul class="app-aviso__opciones">' + (android ? opcionAndroid() + opcionIos() : opcionIos() + opcionAndroid()) + '</ul>' +
    '<button type="button" class="btn btn--ghost app-aviso__cerrar">Ahora no</button>' +
    '</div>';

  var antes = null;
  function cerrar() { if (dialogo.open) dialogo.close(); }
  dialogo.addEventListener("close", function () {
    recordarCierre();
    if (antes && document.contains(antes) && typeof antes.focus === "function") antes.focus();
  });
  // Tocar fuera de la caja (en el fondo oscuro) también cierra
  dialogo.addEventListener("click", function (e) { if (e.target === dialogo) cerrar(); });
  dialogo.querySelector(".app-aviso__cerrar").addEventListener("click", cerrar);
  dialogo.querySelector(".app-aviso__proximamente").addEventListener("click", function (e) { e.preventDefault(); });
  dialogo.querySelector(".app-aviso__instalar").addEventListener("click", recordarCierre);

  var mostrada = false;
  document.addEventListener("ddq:intro-terminada", function () {
    // Una vez por visita: «Ver la intro otra vez» no la vuelve a sacar
    if (mostrada || cerradaHacePoco()) return;
    mostrada = true;
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Esperar a que la intro termine de irse (intro.js la oculta a los 1,3 s)
    setTimeout(function () {
      antes = document.activeElement;
      document.body.appendChild(dialogo);
      dialogo.showModal();
      dialogo.querySelector(".app-aviso__opcion .btn").focus();
    }, reduce ? 300 : 1400);
  });
})();
