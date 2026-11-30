/*
 * SERF SHELLS (lado servidor). Lo usa server.js; no se sirve a la web.
 *
 * - Cada dúo comparte un saldo de conchas (lo gestiona el admin) y un enlace de OBS para los dos.
 * - Claves secretas:
 *     jugador.claveJugador -> entra en serf-shells.html y lanza conchas del saldo del dúo
 *     pareja.clavesObs     -> solo reciben avisos en obs.html (si se ven en directo, nadie puede lanzar con ellas).
 *                             Se reparte la primera; las demás son enlaces antiguos que siguen valiendo
 * - El castigo lo sortea el servidor, así todos los OBS del dúo enseñan el mismo.
 * - Los avisos llegan por SSE. Como los dos usan el mismo enlace, cada OBS manda un identificador propio y
 *   confirma por separado que lo ha enseñado entero: si uno estaba cerrado, le sale al abrirlo.
 * - Los castigos activos se guardan aparte (DB.serf.activos), cada uno con los jugadores que lo tienen. Los crea
 *   la ruleta, para los dos, o el admin, para quien elija.
 */
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_SHELLS = 99;
const MAX_CASTIGOS = 16;
const MAX_STREAMS = 12; // conexiones de OBS abiertas a la vez por dúo
const MAX_ACTIVOS = 10; // castigos activos por dúo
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
    const s = DB.serf;
    for (const p of DB.parejas) {
      for (const j of p.jugadores) {
        if (!j.id) { j.id = crypto.randomUUID(); changed = true; }
        if (!j.claveJugador) { j.claveJugador = newKey(); changed = true; }
      }
      // Antes el saldo y el enlace de OBS eran de cada jugador: se suman las conchas y valen los dos enlaces
      if (!Number.isInteger(p.shells)) {
        p.shells = Math.min(MAX_SHELLS, p.jugadores.reduce((n, j) => n + (j.shells || 0), 0));
        changed = true;
      }
      if (!Array.isArray(p.clavesObs) || !p.clavesObs.length) {
        p.clavesObs = p.jugadores.map(j => j.claveObs).filter(Boolean);
        if (!p.clavesObs.length) p.clavesObs = [newKey()];
        changed = true;
      }
      for (const j of p.jugadores) {
        if ("shells" in j || "claveObs" in j) { delete j.shells; delete j.claveObs; changed = true; }
      }
    }
    if (!Array.isArray(s.activos)) {
      s.activos = [];
      for (const l of s.lanzamientos) {
        if (Object.keys(l.vistos).length) l.vistos = { todos: Date.now() }; // antes se apuntaba por jugador, no por OBS
        if (!l.cumplido) s.activos.push({ ...l.castigo, id: crypto.randomUUID(), fecha: l.fecha, pareja: l.a.id, jugadores: l.a.jugadores, lanzamiento: l.id });
        delete l.cumplido;
      }
      changed = true;
    }
    // Quien deja la pareja deja de tener sus castigos
    const antes = JSON.stringify(s.activos);
    s.activos = s.activos.filter(a => {
      const pareja = pairOf(a.pareja);
      a.jugadores = pareja ? a.jugadores.filter(id => pareja.jugadores.some(j => j.id === id)) : [];
      return a.jugadores.length;
    });
    if (JSON.stringify(s.activos) !== antes) changed = true;

    for (const c of [...streams]) {
      const pareja = byObsKey(c.clave);
      if (!pareja || pareja.id !== c.pareja) { streams.delete(c); c.res.end(); }
    }
    for (const p of DB.parejas) sendActive(p.id);
    return changed;
  }

  // Al salir alguien de la pareja: que no pueda seguir viendo y oyendo los avisos del dúo
  function changeObsLink(pareja) {
    pareja.clavesObs = [newKey()];
    sync(); // desconecta los OBS que usaban el anterior
  }

  function find(test) {
    for (const pareja of DB.parejas) {
      const jugador = pareja.jugadores.find(test);
      if (jugador) return { pareja, jugador };
    }
    return null;
  }
  const pairOf = id => DB.parejas.find(p => p.id === id);
  const isKey = clave => typeof clave === "string" && clave.length >= 32;
  const byPlayerKey = clave => (isKey(clave) ? find(j => j.claveJugador === clave) : null);
  const byObsKey = clave => (isKey(clave) ? DB.parejas.find(p => p.clavesObs.includes(clave)) : undefined);

  function pairById(id) {
    const p = pairOf(id);
    if (!p) throw fail(404, "Ese dúo ya no existe");
    return p;
  }
  function requireObs(clave) {
    const p = byObsKey(clave);
    if (!p) throw fail(403, "Enlace de OBS no válido");
    return p;
  }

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
    const who = byPlayerKey((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
    if (!who) throw fail(401, "Este enlace ya no es válido. Pide uno nuevo al organizador.");
    return who;
  }
  const shortName = riotId => riotId.slice(0, riotId.lastIndexOf("#"));

  /* ---------------------------------------------------- avisos a los OBS */

  const streams = new Set(); // { pareja, clave, obs, res }

  function emitTo(client, tipo, datos) {
    client.res.write("event: " + tipo + "\ndata: " + JSON.stringify(datos) + "\n\n");
  }
  const clients = parejaId => [...streams].filter(c => c.pareja === parejaId);
  const emit = (parejaId, tipo, datos) => clients(parejaId).forEach(c => emitTo(c, tipo, datos));
  const connected = parejaId => new Set(clients(parejaId).map(c => c.obs)).size;

  // Identificador de cada OBS. Sin él (OBS sin almacenamiento o página antigua) se comparte uno común
  const obsId = v => (/^[A-Za-z0-9_-]{8,64}$/.test(String(v || "")) ? String(v) : "comun");
  const seen = (l, obs) => Boolean(l.vistos.todos || l.vistos[obs]);

  const activeOf = l => DB.serf.activos.find(a => a.lanzamiento === l.id);

  function whoHas(a) {
    const pareja = pairOf(a.pareja);
    if (!pareja || a.jugadores.length === pareja.jugadores.length) return "Los dos";
    return pareja.jugadores.filter(j => a.jugadores.includes(j.id)).map(j => shortName(j.riotId)).join(" y ");
  }
  const activeView = a => ({ id: a.id, nombre: a.nombre, detalle: a.detalle, para: whoHas(a) });

  function obsEvent(l) {
    const a = activeOf(l);
    return {
      id: l.id, de: l.de.nombre, dePareja: l.de.pareja, a: l.a.pareja,
      opciones: l.opciones, indice: l.indice, giro: l.giro,
      castigo: l.castigo, para: a ? whoHas(a) : "Los dos", audio: Boolean(l.audio)
    };
  }

  // Castigos activos del dúo que se pueden enseñar. Los de la ruleta, solo cuando ya ha salido:
  // en ese OBS o, si no se indica ninguno, en cualquiera
  function activeFor(parejaId, obs) {
    return DB.serf.activos.filter(a => {
      if (a.pareja !== parejaId) return false;
      const l = a.lanzamiento && DB.serf.lanzamientos.find(x => x.id === a.lanzamiento);
      return !l || (obs ? seen(l, obs) : Object.keys(l.vistos).length > 0);
    }).map(activeView);
  }
  function sendActive(parejaId) {
    for (const c of clients(parejaId)) emitTo(c, "pendientes", activeFor(parejaId, c.obs));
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
    const pareja = byObsKey(clave);
    if (!isAdmin(req) && !(pareja && pareja.id === l.a.id)) throw fail(403, "Sin permiso");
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
        id: l.id, fecha: l.fecha, de: l.de.nombre, dePareja: l.de.pareja, a: l.a.pareja, activo: Boolean(activeOf(l)),
        // Sin destripes: el castigo no es público hasta que ha salido en algún OBS
        castigo: !activeOf(l) || Object.keys(l.vistos).length ? l.castigo.nombre : null
      }))
    };
  }

  function playerView({ pareja, jugador }) {
    const otro = pareja.jugadores.find(j => j !== jugador);
    return {
      nombre: shortName(jugador.riotId), pareja: { id: pareja.id, nombre: pareja.nombre },
      companero: otro ? shortName(otro.riotId) : null,
      shells: pareja.shells, claveObs: pareja.clavesObs[0], obsConectados: connected(pareja.id),
      activos: activeFor(pareja.id)
    };
  }

  function adminView() {
    const s = DB.serf;
    return {
      activo: s.activo, audio: s.audio, castigos: s.castigos, maxCastigos: MAX_CASTIGOS,
      parejas: DB.parejas.map(p => ({
        id: p.id, nombre: p.nombre, shells: p.shells, claveObs: p.clavesObs[0], obsConectados: connected(p.id),
        jugadores: p.jugadores.map(j => ({
          id: j.id, riotId: j.riotId, claveJugador: j.claveJugador,
          castigos: s.activos.filter(a => a.jugadores.includes(j.id)).map(a => ({ ...activeView(a), ruleta: Boolean(a.lanzamiento) }))
        }))
      })),
      lanzamientos: s.lanzamientos.slice(-50).reverse().map(l => ({
        id: l.id, fecha: l.fecha, de: l.de.nombre, dePareja: l.de.pareja, a: l.a.pareja,
        castigo: l.castigo, audio: l.audio, activo: Boolean(activeOf(l)),
        vistos: Object.keys(l.vistos).length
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
    if (pareja.shells < 1) throw fail(409, "A tu dúo no le quedan SERF SHELLS.");
    const target = DB.parejas.find(p => p.id === body.objetivo);
    if (!target) throw badRequest("Elige a qué dúo se la lanzas");
    if (target.id === pareja.id) throw badRequest("No puedes lanzársela a tu propio dúo");
    if (body.audio && !s.audio) throw fail(409, "Los audios están desactivados. Quita el audio y vuelve a lanzar.");
    const wav = body.audio ? parseAudio(body.audio) : null;

    const indice = crypto.randomInt(s.castigos.length);
    const l = {
      id: crypto.randomUUID(), intento: body.intento, fecha: Date.now(),
      de: { jugador: jugador.id, nombre: shortName(jugador.riotId), pareja: pareja.nombre, parejaId: pareja.id },
      a: { id: target.id, pareja: target.nombre },
      opciones: s.castigos.map(c => c.nombre), indice, giro: crypto.randomInt(1000) / 1000,
      castigo: { nombre: s.castigos[indice].nombre, detalle: s.castigos[indice].detalle },
      audio: Boolean(wav), vistos: {}
    };
    if (wav) {
      fs.mkdirSync(audioDir, { recursive: true });
      fs.writeFileSync(audioFile(l), wav);
    }
    pareja.shells--;
    s.lanzamientos.push(l);
    activate(target, target.jugadores.map(j => j.id), l.castigo, l.id);
    save();
    emit(target.id, "lanzamiento", obsEvent(l));
    return send(res, 201, { id: l.id, yo: playerView({ pareja, jugador }) });
  }

  function activate(pareja, jugadores, castigo, lanzamiento) {
    DB.serf.activos.push({
      id: crypto.randomUUID(), fecha: Date.now(), pareja: pareja.id, jugadores,
      nombre: castigo.nombre, detalle: castigo.detalle, lanzamiento: lanzamiento || null
    });
  }

  // Deja de estar activo y, si su animación estaba saliendo o por salir en algún OBS, se corta
  function deactivate(a) {
    DB.serf.activos = DB.serf.activos.filter(x => x !== a);
    if (a.lanzamiento) emit(a.pareja, "cancelado", { id: a.lanzamiento });
    sendActive(a.pareja);
  }

  // Aviso de prueba: ni gasta conchas ni se guarda
  function testObs(pareja) {
    if (!connected(pareja.id)) throw fail(409, "No hay ningún OBS conectado. Añade el enlace del dúo como «Navegador» en OBS y vuelve a probar.");
    const s = DB.serf, indice = crypto.randomInt(s.castigos.length);
    emit(pareja.id, "lanzamiento", {
      id: "prueba-" + crypto.randomUUID(), prueba: true, de: "Prueba", dePareja: "el organizador", a: pareja.nombre,
      opciones: s.castigos.map(c => c.nombre), indice, giro: 0.5, para: "Los dos",
      castigo: { nombre: s.castigos[indice].nombre, detalle: s.castigos[indice].detalle }, audio: false
    });
  }

  function openStream(req, res, clave, obs) {
    const pareja = requireObs(clave);
    // Si hay demasiadas se cierra la más antigua: algunos proxies (Live Server) dejan conexiones muertas al recargar
    const abiertas = clients(pareja.id);
    if (abiertas.length >= MAX_STREAMS) { streams.delete(abiertas[0]); abiertas[0].res.end(); }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store",
      Connection: "keep-alive", "X-Accel-Buffering": "no"
    });
    const client = { pareja: pareja.id, clave, obs, res };
    streams.add(client);
    res.on("close", () => streams.delete(client));
    res.on("error", () => streams.delete(client));
    res.write("retry: 3000\n\n");
    emitTo(client, "pendientes", activeFor(pareja.id, obs));
    DB.serf.lanzamientos
      .filter(l => l.a.id === pareja.id && activeOf(l) && !seen(l, obs))
      .forEach(l => emitTo(client, "lanzamiento", obsEvent(l)));
  }

  /* --------------------------------------------------------- rutas web */

  const lastTest = new Map(); // pareja -> último aviso de prueba

  async function handlePublic(req, res, pathname) {
    const route = req.method + " " + pathname.slice("/api/serf/".length);
    const query = new URL("http://localhost" + req.url).searchParams;

    if (route === "GET estado") return send(res, 200, publicView());
    if (route === "GET yo") return send(res, 200, playerView(requirePlayer(req)));
    if (route === "POST lanzar") return launch(req, res);

    if (route === "POST probar") {
      const { pareja } = requirePlayer(req);
      if (Date.now() - (lastTest.get(pareja.id) || 0) < 5000) throw fail(429, "Espera unos segundos antes de volver a probar.");
      testObs(pareja);
      lastTest.set(pareja.id, Date.now());
      return send(res, 200, { ok: true });
    }

    if (route === "GET obs") {
      const pareja = requireObs(query.get("k"));
      return send(res, 200, { pareja: pareja.nombre, nombre: pareja.jugadores.map(j => shortName(j.riotId)).join(" y ") });
    }
    if (route === "GET obs/eventos") return openStream(req, res, query.get("k"), obsId(query.get("o")));
    if (route === "POST obs/visto") {
      const body = await readBody(req);
      const pareja = requireObs(body.k);
      const l = throwById(body.id), obs = obsId(body.o);
      if (l.a.id !== pareja.id) throw fail(403, "Sin permiso");
      if (!seen(l, obs) && Object.keys(l.vistos).length < 30) {
        l.vistos[obs] = Date.now();
        save();
      }
      sendActive(pareja.id);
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

    if (what === "parejas" && id && method === "POST") {
      const pareja = pairById(id);
      if (sub === "shells") {
        // Se suma o resta sobre el saldo real: no pisa un lanzamiento hecho mientras tanto
        if (!Number.isInteger(body.cambio) || Math.abs(body.cambio) > MAX_SHELLS) throw badRequest("Cantidad no válida");
        pareja.shells = Math.max(0, Math.min(MAX_SHELLS, pareja.shells + body.cambio));
        return done();
      }
      if (sub === "enlace-obs") {
        changeObsLink(pareja);
        return done();
      }
      if (sub === "probar") {
        testObs(pareja);
        return send(res, 200, adminView());
      }
    }

    if (what === "jugadores" && id && sub === "enlace" && method === "POST") {
      const { pareja, jugador } = playerById(id);
      jugador.claveJugador = newKey();
      changeObsLink(pareja); // con el enlace personal anterior se podía copiar el de OBS
      return done();
    }

    // Dar un castigo a un jugador o a los dos
    if (what === "activos" && !id && method === "POST") {
      const pareja = pairById(body.pareja);
      const jugadores = body.jugador ? [body.jugador] : pareja.jugadores.map(j => j.id);
      if (!jugadores.every(x => pareja.jugadores.some(j => j.id === x))) throw badRequest("Ese jugador no es de ese dúo");
      const nombre = String(body.nombre || "").trim().slice(0, 22), detalle = String(body.detalle || "").trim().slice(0, 140);
      if (!nombre) throw badRequest("El castigo necesita un nombre");
      if (s.activos.filter(a => a.pareja === pareja.id).length >= MAX_ACTIVOS) throw fail(409, "Ese dúo ya tiene " + MAX_ACTIVOS + " castigos activos. Quita alguno antes.");
      activate(pareja, jugadores, { nombre, detalle });
      sendActive(pareja.id);
      return done();
    }

    // Quitárselo a un jugador. Si era el único que lo tenía, deja de estar activo
    if (what === "activos" && id && sub && method === "DELETE") {
      const a = s.activos.find(x => x.id === id);
      if (!a || !a.jugadores.includes(sub)) throw fail(404, "Ese jugador ya no tiene ese castigo");
      if (a.jugadores.length === 1) deactivate(a);
      else {
        a.jugadores = a.jugadores.filter(x => x !== sub);
        if (a.lanzamiento) emit(a.pareja, "para", { id: a.lanzamiento, para: whoHas(a) });
        sendActive(a.pareja);
      }
      return done();
    }

    if (what === "lanzamientos" && id) {
      const l = throwById(id), a = activeOf(l);
      if (!sub && method === "PUT") {
        if (typeof body.activo !== "boolean") throw badRequest("Falta el estado");
        if (a && !body.activo) deactivate(a);
        if (!a && body.activo) {
          const pareja = pairById(l.a.id);
          activate(pareja, pareja.jugadores.map(j => j.id), l.castigo, l.id);
          for (const c of clients(pareja.id)) if (!seen(l, c.obs)) emitTo(c, "lanzamiento", obsEvent(l));
          sendActive(pareja.id);
        }
        return done();
      }
      if (!sub && method === "DELETE") {
        deleteAudio(l);
        s.lanzamientos = s.lanzamientos.filter(x => x !== l);
        const autor = pairOf(l.de.parejaId) || (find(j => j.id === l.de.jugador) || {}).pareja;
        if (autor) autor.shells = Math.min(MAX_SHELLS, autor.shells + 1);
        if (a) deactivate(a);
        else emit(l.a.id, "cancelado", { id: l.id });
        return done();
      }
      if (sub === "audio" && method === "DELETE") {
        deleteAudio(l);
        emit(l.a.id, "silenciar", { id: l.id });
        return done();
      }
    }

    throw fail(404, "No encontrado");
  }

  if (sync()) save();
  return { sync, changeObsLink, handlePublic, handleAdmin };
};
