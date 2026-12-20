/*
 * Service worker de la PWA (lo genera vite.config.ts con la lista de archivos de esta versión).
 *
 * - Solo guarda la carcasa de la app: HTML, JS, CSS, fuentes e iconos de /app/.
 * - NUNCA guarda ni responde nada de /api/ (datos del torneo, claves, audios) ni de otros dominios
 *   (Data Dragon): esas peticiones van siempre a la red, sin pasar por aquí.
 * - Sin conexión, la app abre igual y avisa de que no puede actualizar los datos.
 */
/* global self, caches */
const VERSION = "f3cda5211eee";
const ARCHIVOS = ["assets/index-Bozocmpd.css","assets/index-DHzsrAoo.js","fuentes/chakra-petch-500.woff2","fuentes/chakra-petch-600.woff2","fuentes/chakra-petch-700.woff2","fuentes/cinzel.woff2","fuentes/inter.woff2","iconos/apple-touch-icon.png","iconos/icono-192.png","iconos/icono-512.png","iconos/icono-maskable-512.png","img/borrut-shell.svg","img/campeon-giiliaras.jpg","img/mark.svg","img/serf-shell.svg","index.html","licencias/MIT-Preact.txt","licencias/OFL-ChakraPetch.txt","licencias/OFL-Cinzel.txt","licencias/OFL-Inter.txt","manifest.json"];
const CACHE = "ddq-carcasa-" + VERSION;
const BASE = new URL("./", self.registration.scope).pathname; // "/app/"

self.addEventListener("install", evento => {
  evento.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Uno a uno: si falta algo que no es imprescindible, la app se instala igual
    await Promise.all(ARCHIVOS.map(async f => {
      try { await cache.add(new Request(BASE + f, { cache: "reload" })); }
      catch (e) { if (f === "index.html") throw e; }
    }));
  })());
});

self.addEventListener("activate", evento => {
  evento.waitUntil((async () => {
    for (const nombre of await caches.keys()) {
      if (nombre.startsWith("ddq-carcasa-") && nombre !== CACHE) await caches.delete(nombre);
    }
    await self.clients.claim();
  })());
});

// La página pide usar ya la versión nueva (botón «Actualizar»)
self.addEventListener("message", evento => {
  if (evento.data === "saltar") self.skipWaiting();
});

self.addEventListener("fetch", evento => {
  const peticion = evento.request;
  if (peticion.method !== "GET") return;
  const url = new URL(peticion.url);
  if (url.origin !== self.location.origin) return; // Data Dragon y demás: a la red, sin guardar
  if (url.pathname.startsWith("/api/")) return; // nunca
  if (!url.pathname.startsWith(BASE)) return;

  // La página: primero la red (para tener siempre la última), y sin conexión la guardada
  if (peticion.mode === "navigate") {
    evento.respondWith((async () => {
      try {
        return await fetch(peticion);
      } catch {
        const cache = await caches.open(CACHE);
        return (await cache.match(BASE + "index.html")) || Response.error();
      }
    })());
    return;
  }

  // Lo demás de la carcasa: lo guardado (cada versión tiene nombres de archivo distintos)
  const relativa = url.pathname.slice(BASE.length);
  if (!ARCHIVOS.includes(relativa)) return;
  evento.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const guardada = await cache.match(BASE + relativa);
    if (guardada) return guardada;
    const respuesta = await fetch(peticion);
    if (respuesta.ok) cache.put(BASE + relativa, respuesta.clone());
    return respuesta;
  })());
});
