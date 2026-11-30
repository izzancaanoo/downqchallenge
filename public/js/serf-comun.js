/* Utilidades compartidas por la página de SERF SHELLS y el panel de admin. */
window.Serf = (function () {
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  // navigator.clipboard solo existe con HTTPS o en localhost; si no, se copia a la antigua
  function copy(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    var t = document.createElement("textarea");
    t.value = text;
    t.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(t);
    t.select();
    var ok = document.execCommand("copy");
    t.remove();
    return ok ? Promise.resolve() : Promise.reject(new Error("No se pudo copiar"));
  }

  // La clave va tras la almohadilla: el navegador no la envía en la dirección de la página
  function link(page, key) { return new URL(page, location.href).href.split("#")[0] + "#k=" + key; }

  // Cambia el HTML solo si es distinto, sin perder el foco (elementos con data-f)
  function setHTML(el, html) {
    if (el._html === html) return;
    var a = document.activeElement, f = a && el.contains(a) ? a.dataset.f : null;
    el.innerHTML = el._html = html;
    if (f) Array.prototype.some.call(el.querySelectorAll("[data-f]"), function (x) {
      if (x.dataset.f !== f) return false;
      x.focus();
      return true;
    });
  }

  var fmt = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return { esc: esc, copy: copy, link: link, setHTML: setHTML, date: function (ts) { return fmt.format(new Date(ts)); } };
})();
