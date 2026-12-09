/* Apartado «DownQ Client»: versión, tamaño y fecha del último instalador, sacados de GitHub por el servidor.
   Sin servidor (Live Server), el botón se queda apuntando a la página de descargas de GitHub. */
(function () {
  var btn = document.getElementById("clientDownload"), meta = document.getElementById("clientMeta");
  if (!btn) return;
  fetch("api/cliente", { cache: "no-store" })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (c) {
      btn.href = "api/cliente/descargar";
      var mb = Math.round(c.tamano / 1048576);
      var fecha = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "long", timeZone: "Europe/Madrid" }).format(new Date(c.fecha));
      meta.textContent = "Versión " + c.version + " · " + mb + " MB · " + fecha;
      btn.setAttribute("aria-label", "Descargar DownQ Client " + c.version + " para Windows (" + mb + " MB)");
    })
    .catch(function () { /* se queda el enlace a GitHub */ });
})();
