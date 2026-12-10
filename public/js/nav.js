/* Enseña «Widgets OBS» en la barra a quien ya ha entrado en SERF SHELLS con su enlace personal en este navegador. */
(function () {
  var a = document.querySelector(".nav__widgets");
  if (!a) return;
  try { a.hidden = !localStorage.getItem("ddq-serf-clave"); } catch (e) { /* sin almacenamiento: se queda oculto */ }
})();
