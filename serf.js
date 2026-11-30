/*
 * SERF SHELLS (lado servidor). Lo usa server.js; no se sirve a la web.
 *
 * - Cada jugador tiene un saldo de conchas (lo gestiona el admin) y dos claves secretas:
 *     claveJugador -> entra en serf-shells.html y lanza conchas
 *     claveObs     -> solo recibe avisos en obs.html (si se ve en directo, nadie puede lanzar con ella)
 * - El castigo lo sortea el servidor, así los dos OBS del dúo enseñan el mismo.
 * - Los avisos llegan por SSE. Cada uno sigue pendiente hasta que el OBS de ese jugador confirma
 *   que lo ha enseñado entero, así que no se pierde si OBS estaba cerrado.
 */
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_SHELLS = 99;
const MAX_CASTIGOS = 16;
const MAX_STREAMS = 8; // conexiones de OBS abiertas a la vez por jugador
const AUDIO_RATE = 24000; // WAV mono de 16 bits a 24 kHz: lo genera la web y suena en cualquier OBS
const AUDIO_SECONDS = 10;
const AUDIO_MAX_BYTES = 44 + AUDIO_RATE * 2 * (AUDIO_SECONDS + 0.5);
const BODY_MAX = Math.ceil(AUDIO_MAX_BYTES * 4 / 3) + 4096; // el audio viaja en base64

// Nada que perjudique al resto del equipo: son partidas clasificatorias con más gente
const CASTIGOS = [
  ["Modo susurro", "Los dos habláis susurrando durante toda la partida."],
  ["Solo en rima", "Todo lo que os digáis durante la partida tiene que rimar."],
  ["Comentaristas", "Narrad vuestra partida como si fuera la final de los Worlds."],
  ["Acento obligatorio", "Elegid un acento y mantenedlo hasta que acabe la partida."],
  ["Piropo al rival", "Cada vez que os maten, felicitad al rival en voz alta."],
  ["Karaoke", "Cantad juntos un estribillo durante la pantalla de carga."],
  ["Sentadillas", "Al acabar, cada uno hace 3 sentadillas por cada muerte suya."],
  ["Skin básica", "Los dos jugáis con el aspecto básico del campeón."],
  ["Sombrero puesto", "Jugad toda la partida con algo ridículo en la cabeza."],
  ["De usted", "Trataos de usted y con muchísima educación toda la partida."]
];

module.exports = function createSerf({ DB, save, send, readBody, isAdmin, badRequest, audioDir }) {
  const fail = (status, msg) => Object.assign(new Error(msg), { status });
  const newKey = () => crypto.randomBytes(24).toString("base64url");

  /* ------------------------------------------------------------- datos */

  // Completa lo que falte y corta los OBS cuyo enlace ya no vale. Devuelve true si cambió algo.
  function sync() {
    let changed = false;
    if (!DB.serf) {
      DB.serf = {
        activo: true, audio: true, lanzamientos: [],
        castigos: CASTIGOS.map(([nombre, detalle]) => ({ id: crypto.randomUUID(), nombre, detalle }))
      };
      changed = true;
    }
    for (const p of DB.parejas) {
      for (const j of p.jugadores) {
        if (!j.id) { j.id = crypto.randomUUID(); changed = true; }
        if (!Number.isInteger(j.shells)) { j.shells = 0; changed = true; }
        if (!j.claveJugador) { j.claveJugador = newKey(); changed = true; }
        if (!j.claveObs) { j.claveObs = newKey(); changed = true; }
      }
    }
    for (const c of [...streams]) {
      const who = byKey("claveObs", c.clave);
      if (!who || who.jugador.id !== c.jugador) { streams.delete(c); c.res.end(); }
    }
    return changed;
  }

  function find(test) {
    for (const pareja of DB.parejas) {
      const jugador = pareja.jugadores.find(test);
      if (jugador) return { pareja, jugador };
    }
    return null;
  }
  const byKey = (campo, clave) => (typeof clave === "string" && clave.length >= 32 ? find(j => j[campo] === clave) : null);

  function playerById(id) {
    const who = find(j => j.id === id);
    if (!who) throw fail(404, "Ese jugador ya no existe");
    return who;
  }
  function throwById(id) {
    const l = DB.serf.lanzamientos.find(x => x.id === id);
    if (!l) throw fail(404, "Ese lanzamiento ya no existe");
    return l;
  }
  function requirePlayer(req) {
    const who = byKey("claveJugador", (req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
    if (!who) throw fail(401, "Este enlace ya no es válido. Pide uno nuevo al organizador.");
    return who;
  }
  const shortName = riotId => riotId.slice(0, riotId.lastIndexOf("#"));

  /* ---------------------------------------------------- avisos a los OBS */

  const streams = new Set(); // { jugador, clave, res }

  function emit(jugadorId, tipo, datos) {
    const msg = "event: " + tipo + "\ndata: " + JSON.stringify(datos) + "\n\n";
    for (const c of streams) if (c.jugador === jugadorId) c.res.write(msg);
  }
  const connected = id => [...streams].some(c => c.jugador === id);

  function obsEvent(l) {
    return {
      id: l.id, de: l.de.nombre, dePareja: l.de.pareja, a: l.a.pareja,
      opciones: l.opciones, indice: l.indice, giro: l.giro,
      castigo: l.castigo, audio: Boolean(l.audio)
    };
  }
  // Castigos que ese jugador ya ha visto en la ruleta y aún no se han cumplido
  function badges(jugadorId) {
    return DB.serf.lanzamientos
      .filter(l => !l.cumplido && l.vistos[jugadorId])
      .map(l => ({ id: l.id, nombre: l.castigo.nombre }));
  }
  function sendBadges(l) {
    for (const id of l.a.jugadores) emit(id, "pendientes", badges(id));
  }

  // Mantiene vivas las conexiones a través de proxies
  setInterval(() => { for (const c of streams) c.res.write(": sigue\n\n"); }, 20e3).unref();

  /* -------------------------------------------------------------- audio */

  const audioFile = l => path.join(audioDir, l.id + ".wav");

  function parseAudio(base64) {
    if (typeof base64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw badRequest("El audio no es válido");
    const b = Buffer.from(base64, "base64");
    const ok = b.length > 44 && b.length <= AUDIO_MAX_BYTES &&
      b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 16) === "WAVEfmt " &&
      b.readUInt32LE(16) === 16 && b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === 1 &&
      b.readUInt32LE(24) === AUDIO_RATE && b.readUInt16LE(34) === 16 &&
      b.toString("latin1", 36, 40) === "data" && b.readUInt32LE(40) === b.length - 44;
    if (!ok) throw badRequest("El audio no es válido o dura más de " + AUDIO_SECONDS + " segundos");
    return b;
  }

  function deleteAudio(l) {
    if (!l.audio) return;
    fs.rmSync(audioFile(l), { force: true });
    l.audio = false;
  }

  function sendAudio(req, res, id, clave) {
    const l = throwById(id);
    const who = byKey("claveObs", clave);
    if (!isAdmin(req) && !(who && l.a.jugadores.includes(who.jugador.id))) throw fail(403, "Sin permiso");
    let buf = null;
    if (l.audio) { try { buf = fs.readFileSync(audioFile(l)); } catch {} }
    if (!buf) throw fail(404, "Este lanzamiento no tiene audio");
    res.writeHead(200, {
      "Content-Type": "audio/wav", "Content-Length": buf.length,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"
    });
    res.end(buf);
  }

  /* ------------------------------------------------------------- vistas */

  function publicView() {
    const s = DB.serf;
    return {
      activo: s.activo, audio: s.audio, segundos: AUDIO_SECONDS, frecuencia: AUDIO_RATE,
      castigos: s.castigos.map(c => ({ nombre: c.nombre, detalle: c.detalle })),
      parejas: DB.parejas.map(p => ({ id: p.id, nombre: p.nombre, jugadores: p.jugadores.map(j => shortName(j.riotId)) })),
      lanzamientos: s.lanzamientos.slice(-15).reverse().map(l => ({
        id: l.id, fecha: l.fecha, de: l.de.nombre, dePareja: l.de.pareja, a: l.a.pareja, cumplido: l.cumplido,
        // Sin destripes: el castigo no es público hasta que ha salido en algún OBS
        castigo: l.cumplido || Object.keys(l.vistos).length ? l.castigo.nombre : null
      }))
    };
  }

  function playerView({ pareja, jugador }) {
    const otro = pareja.jugadores.find(j => j !== jugador);
    return {
      nombre: shortName(jugador.riotId), pareja: { id: pareja.id, nombre: pareja.nombre },
      companero: otro ? shortName(otro.riotId) : null,
      shells: jugador.shells, claveObs: jugador.claveObs, obsConectado: connected(jugador.id)
    };
  }

  function adminView() {
    const s = DB.serf;
    return {
      activo: s.activo, audio: s.audio, castigos: s.castigos, maxCastigos: MAX_CASTIGOS,
      parejas: DB.parejas.map(p => ({
        id: p.id, nombre: p.nombre,
        jugadores: p.jugadores.map(j => ({
          id: j.id, riotId: j.riotId, shells: j.shells,
          claveJugador: j.claveJugador, claveObs: j.claveObs, obsConectado: connected(j.id)
        }))
      })),
      lanzamientos: s.lanzamientos.slice(-50).reverse().map(l => ({
        id: l.id, fecha: l.fecha, de: l.de.nombre, dePareja: l.de.pareja, a: l.a.pareja,
        castigo: l.castigo, audio: l.audio, cumplido: l.cumplido,
        vistos: l.a.jugadores.filter(id => l.vistos[id]).length, total: l.a.jugadores.length
      }))
    };
  }

  /* ----------------------------------------------------------- lanzar */

  // Todo lo que va después de leer la petición es síncrono: dos lanzamientos a la vez
  // no pueden gastar la misma concha
  async function launch(req, res) {
    requirePlayer(req); // antes de aceptar un cuerpo grande
    const body = await readBody(req, BODY_MAX);
    const { pareja, jugador } = requirePlayer(req);
    const s = DB.serf;

    if (!/^[0-9a-f-]{16,40}$/i.test(String(body.intento || ""))) throw badRequest("Falta el identificador del lanzamiento");
    // Si se repite la misma petición (doble clic, corte de red…) no se gasta otra concha
    const repetido = s.lanzamientos.find(l => l.intento === body.intento && l.de.jugador === jugador.id);
    if (repetido) return send(res, 200, { id: repetido.id, yo: playerView({ pareja, jugador }) });

    if (!s.activo) throw fail(409, "Los lanzamientos están pausados ahora mismo.");
    if (jugador.shells < 1) throw fail(409, "No te quedan SERF SHELLS.");
    const target = DB.parejas.find(p => p.id === body.objetivo);
    if (!target) throw badRequest("Elige a qué dúo se la lanzas");
    if (target.id === pareja.id) throw badRequest("No puedes lanzársela a tu propio dúo");
    if (body.audio && !s.audio) throw fail(409, "Los audios están desactivados. Quita el audio y vuelve a lanzar.");
    const wav = body.audio ? parseAudio(body.audio) : null;

    const indice = crypto.randomInt(s.castigos.length);
    const l = {
      id: crypto.randomUUID(), intento: body.intento, fecha: Date.now(),
      de: { jugador: jugador.id, nombre: shortName(jugador.riotId), pareja: pareja.nombre },
      a: { id: target.id, pareja: target.nombre, jugadores: target.jugadores.map(j => j.id) },
      opciones: s.castigos.map(c => c.nombre), indice, giro: crypto.randomInt(1000) / 1000,
      castigo: { nombre: s.castigos[indice].nombre, detalle: s.castigos[indice].detalle },
      audio: Boolean(wav), vistos: {}, cumplido: false
    };
    if (wav) {
      fs.mkdirSync(audioDir, { recursive: true });
      fs.writeFileSync(audioFile(l), wav);
    }
    jugador.shells--;
    s.lanzamientos.push(l);
    save();
    for (const id of l.a.jugadores) emit(id, "lanzamiento", obsEvent(l));
    return send(res, 201, { id: l.id, yo: playerView({ pareja, jugador }) });
  }

  // Aviso de prueba: ni gasta conchas ni se guarda
  function testObs(jugador) {
    if (!connected(jugador.id)) throw fail(409, "Su OBS no está conectado. Añade el enlace como «Navegador» en OBS y vuelve a probar.");
    const s = DB.serf, indice = crypto.randomInt(s.castigos.length);
    emit(jugador.id, "lanzamiento", {
      id: "prueba-" + crypto.randomUUID(), prueba: true, de: "Prueba", dePareja: "el organizador", a: "tu dúo",
      opciones: s.castigos.map(c => c.nombre), indice, giro: 0.5,
      castigo: { nombre: s.castigos[indice].nombre, detalle: s.castigos[indice].detalle }, audio: false
    });
  }

  function openStream(req, res, clave) {
    const who = byKey("claveObs", clave);
    if (!who) throw fail(403, "Enlace de OBS no válido");
    const { jugador } = who;
    // Si hay demasiadas se cierra la más antigua: algunos proxies (Live Server) dejan conexiones muertas al recargar
    const abiertas = [...streams].filter(c => c.jugador === jugador.id);
    if (abiertas.length >= MAX_STREAMS) { streams.delete(abiertas[0]); abiertas[0].res.end(); }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store",
      Connection: "keep-alive", "X-Accel-Buffering": "no"
    });
    const client = { jugador: jugador.id, clave, res };
    streams.add(client);
    res.on("close", () => streams.delete(client));
    res.on("error", () => streams.delete(client));
    res.write("retry: 3000\n\n");
    emitTo(client, "pendientes", badges(jugador.id));
    DB.serf.lanzamientos
      .filter(l => !l.cumplido && l.a.jugadores.includes(jugador.id) && !l.vistos[jugador.id])
      .forEach(l => emitTo(client, "lanzamiento", obsEvent(l)));
  }
  function emitTo(client, tipo, datos) {
    client.res.write("event: " + tipo + "\ndata: " + JSON.stringify(datos) + "\n\n");
  }

  /* --------------------------------------------------------- rutas web */

  const lastTest = new Map(); // jugador -> último aviso de prueba

  async function handlePublic(req, res, pathname) {
    const route = req.method + " " + pathname.slice("/api/serf/".length);
    const query = new URL("http://localhost" + req.url).searchParams;

    if (route === "GET estado") return send(res, 200, publicView());
    if (route === "GET yo") return send(res, 200, playerView(requirePlayer(req)));
    if (route === "POST lanzar") return launch(req, res);

    if (route === "POST probar") {
      const { jugador } = requirePlayer(req);
      if (Date.now() - (lastTest.get(jugador.id) || 0) < 5000) throw fail(429, "Espera unos segundos antes de volver a probar.");
      testObs(jugador);
      lastTest.set(jugador.id, Date.now());
      return send(res, 200, { ok: true });
    }

    if (route === "GET obs") {
      const who = byKey("claveObs", query.get("k"));
      if (!who) throw fail(403, "Enlace de OBS no válido");
      return send(res, 200, { nombre: shortName(who.jugador.riotId), pareja: who.pareja.nombre });
    }
    if (route === "GET obs/eventos") return openStream(req, res, query.get("k"));
    if (route === "POST obs/visto") {
      const body = await readBody(req);
      const who = byKey("claveObs", body.k);
      if (!who) throw fail(403, "Enlace de OBS no válido");
      const l = throwById(body.id);
      if (!l.a.jugadores.includes(who.jugador.id)) throw fail(403, "Sin permiso");
      if (!l.vistos[who.jugador.id]) {
        l.vistos[who.jugador.id] = Date.now();
        save();
      }
      emit(who.jugador.id, "pendientes", badges(who.jugador.id));
      return send(res, 200, { ok: true });
    }

    const audio = route.match(/^GET audio\/([0-9a-f-]{36})$/);
    if (audio) return sendAudio(req, res, audio[1], query.get("k"));
    throw fail(404, "No encontrado");
  }

  /* ---------------------------------------- rutas de admin (ya con sesión) */

  async function handleAdmin(req, res, parts) {
    const method = req.method;
    const done = () => { save(); return send(res, 200, adminView()); };
    if (!parts.length && method === "GET") return send(res, 200, adminView());
    const body = method === "GET" ? {} : await readBody(req);
    const [what, id, sub] = parts;
    const s = DB.serf;

    if (what === "config" && method === "PUT") {
      if (typeof body.activo === "boolean") s.activo = body.activo;
      if (typeof body.audio === "boolean") s.audio = body.audio;
      return done();
    }

    if (what === "castigos" && method === "PUT") {
      if (!Array.isArray(body.castigos)) throw badRequest("Faltan los castigos");
      const list = body.castigos.map(c => ({
        id: crypto.randomUUID(),
        nombre: String((c && c.nombre) || "").trim().slice(0, 22),
        detalle: String((c && c.detalle) || "").trim().slice(0, 140)
      }));
      if (list.some(c => !c.nombre)) throw badRequest("Todos los castigos necesitan un nombre");
      if (list.length < 2 || list.length > MAX_CASTIGOS) throw badRequest("La ruleta necesita entre 2 y " + MAX_CASTIGOS + " castigos");
      s.castigos = list;
      return done();
    }

    if (what === "jugadores" && id && method === "POST") {
      const { jugador } = playerById(id);
      if (sub === "shells") {
        // Se suma o resta sobre el saldo real: no pisa un lanzamiento hecho mientras tanto
        if (!Number.isInteger(body.cambio) || Math.abs(body.cambio) > MAX_SHELLS) throw badRequest("Cantidad no válida");
        jugador.shells = Math.max(0, Math.min(MAX_SHELLS, jugador.shells + body.cambio));
        return done();
      }
      if (sub === "enlaces") {
        jugador.claveJugador = newKey();
        jugador.claveObs = newKey();
        sync(); // desconecta el OBS que usaba el enlace anterior
        return done();
      }
      if (sub === "probar") {
        testObs(jugador);
        return send(res, 200, adminView());
      }
    }

    if (what === "lanzamientos" && id) {
      const l = throwById(id);
      if (!sub && method === "PUT") {
        if (typeof body.cumplido !== "boolean") throw badRequest("Falta el estado");
        l.cumplido = body.cumplido;
        // Al cumplirse ya no tiene que salir en ningún OBS; si se reabre, sale donde falte por verse
        for (const jid of l.a.jugadores) {
          if (l.cumplido) emit(jid, "cancelado", { id: l.id });
          else if (!l.vistos[jid]) emit(jid, "lanzamiento", obsEvent(l));
        }
        sendBadges(l);
        return done();
      }
      if (!sub && method === "DELETE") {
        deleteAudio(l);
        s.lanzamientos = s.lanzamientos.filter(x => x !== l);
        const autor = find(j => j.id === l.de.jugador);
        if (autor) autor.jugador.shells = Math.min(MAX_SHELLS, autor.jugador.shells + 1);
        for (const jid of l.a.jugadores) emit(jid, "cancelado", { id: l.id });
        sendBadges(l);
        return done();
      }
      if (sub === "audio" && method === "DELETE") {
        deleteAudio(l);
        for (const jid of l.a.jugadores) emit(jid, "silenciar", { id: l.id });
        return done();
      }
    }

    throw fail(404, "No encontrado");
  }

  if (sync()) save();
  return { sync, handlePublic, handleAdmin };
};
