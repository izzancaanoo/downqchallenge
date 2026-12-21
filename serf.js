/*
 * SERF SHELLS (lado servidor). Lo usa server.js; no se sirve a la web.
 *
 * - Cada jugador tiene su saldo de conchas (lo gestiona el admin) y dos claves secretas:
 *     jugador.claveJugador -> entra en serf-shells.html y lanza conchas de su saldo
 *     jugador.claveObs     -> solo recibe avisos en obs.html (si se ve en directo, nadie puede lanzar con ella)
 * - El castigo lo sortea el servidor, así todos los OBS del jugador enseñan el mismo.
 * - Los avisos llegan por SSE. Un jugador puede poner el enlace en varios OBS: cada uno manda un identificador
 *   propio y confirma por separado que lo ha enseñado entero. Si uno estaba cerrado, le sale al abrirlo.
 * - Los castigos activos se guardan aparte (DB.serf.activos), cada uno de un jugador. Los crea la ruleta o el admin.
 * - Castigos especiales, según su nombre (ver tipoDe):
 *     «Campeón Random» / «Rol Random» -> después sale una segunda ruleta con el campeón o el rol que hay que jugar
 *     «AEGIS» -> su siguiente partida da el doble de PRZPOINTS si gana y no quita si pierde; se gasta solo (server.js)
 *     «Reverse» -> como la carta del UNO: a quien le llega no le toca nada y la concha vuelve a quien la lanzó,
 *                  que gira su propia ruleta (sin Reverse) sin gastar conchas
 * - BORRUT SHELL (DB.serf.borrut): concha legendaria dorada que solo se lanza una vez en todo el torneo. La lanza
 *   alguien que no juega (Arnau 51) con su propio enlace (borrut.clave). La animación sale en los OBS de todos. Su ruleta tiene castigos fuertes y un
 *   premio que suma PRZPOINTS (DB.config.puntos.premio): se guarda como una «partida» con premio: true.
 * - Clips: cuando un OBS enseña el resultado de la ruleta, avisa (POST obs/resultado) y se llama a onResultado
 *   una sola vez por lanzamiento; server.js se lo pasa a DownQClipper, que clipea el directo de quien la recibe.
 * - Castigos de PRZPOINTS: si el nombre empieza por un número con signo («-50», «+30 PRZPOINTS»), se suman o
 *   restan al momento en vez de quedar activo. Se guardan como una «partida» con puntos: n (ver rules.js).
 * - Reparto diario: cada día del torneo (entre DB.config.inicio y fin) a las 12:00 de Madrid todos los jugadores
 *   reciben una concha (hasta MAX_SHELLS). El primer día, si empieza más tarde de las 12, se da al empezar.
 *   DB.serf.ultimoReparto guarda el día del último, así no se repite al reiniciar y, si el servidor estaba
 *   apagado a esa hora, se hace al arrancar.
 * - Castigos que se quitan solos (reglaDe): con las partidas que encuentra Riot se comprueba si se han cumplido
 *   (campeón o rol que tocó, partidas sin Destello) y, al llegar a las que pide su descripción, se quitan.
 *   Los que no se pueden comprobar (Comentarista, Karaoke…) los quita el admin.
 */
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_SHELLS = 99;
const HORA_REPARTO = 12; // cada día a esta hora (de Madrid) todos reciben una concha
const MAX_CASTIGOS = 16;
const MAX_STREAMS = 12; // conexiones de OBS abiertas a la vez por jugador
const MAX_ACTIVOS = 10; // castigos activos por jugador
const AUDIO_RATE = 24000; // WAV mono de 16 bits a 24 kHz: lo genera la web y suena en cualquier OBS
const AUDIO_SECONDS = 10;
const AUDIO_MAX_BYTES = 44 + AUDIO_RATE * 2 * (AUDIO_SECONDS + 0.5);
const BODY_MAX = Math.ceil(AUDIO_MAX_BYTES * 4 / 3) + 4096; // el audio viaja en base64

// Nada que perjudique al resto del equipo: son partidas clasificatorias con más gente
const CASTIGOS = [
  ["Modo susurro", "Habla susurrando durante toda la partida."],
  ["Solo en rima", "Todo lo que digas durante la partida tiene que rimar."],
  ["Comentarista", "Narra tu partida como si fuera la final de los Worlds."],
  ["Acento obligatorio", "Elige un acento y mantenlo hasta que acabe la partida."],
  ["Piropo al rival", "Cada vez que te maten, felicita al rival en voz alta."],
  ["Karaoke", "Canta un estribillo durante la pantalla de carga."],
  ["Sentadillas", "Al acabar, haz 3 sentadillas por cada muerte tuya."],
  ["Skin básica", "Juega con el aspecto básico del campeón."],
  ["Sombrero puesto", "Juega toda la partida con algo ridículo en la cabeza."],
  ["De usted", "Trata de usted al chat, con muchísima educación, toda la partida."]
];

// Textos por defecto de cuando el torneo era por parejas, en el mismo orden que CASTIGOS.
// Si siguen sin editar, se cambian por los de arriba
const CASTIGOS_DUO = [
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

const plano = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// Qué tiene de especial un castigo (sin tildes ni mayúsculas): "campeon", "rol", "aegis", "reverse" o "".
// AEGIS y Reverse, por el nombre; campeón y rol al azar, por el nombre o la descripción
// («Solo un campeón: juega tus siguientes tres partidas con un campeón aleatorio»)
function tipoDe(nombre, detalle) {
  const n = plano(nombre), t = n + " " + plano(detalle);
  const azar = /random|aleatori|al azar/;
  if (/\baegis\b/.test(n)) return "aegis";
  if (/\brevers[eo]\b/.test(n)) return "reverse";
  if (/campeon/.test(n) && azar.test(n)) return "campeon";
  if (/\brol\b/.test(n) && azar.test(n)) return "rol";
  if (/campeon/.test(t) && azar.test(t)) return "campeon";
  if (/\brol\b/.test(t) && azar.test(t)) return "rol";
  return "";
}

// Cuántas partidas pide un castigo, por su descripción: «tus 5 siguientes partidas», «tres partidas»… (si no, 1)
const NUMEROS = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10 };
function partidasDe(nombre, detalle) {
  const t = plano(nombre + " " + detalle);
  const m = t.match(/\b(\d{1,2}|una?|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s+(?:siguientes\s+|proximas\s+)?partidas?\b/) ||
    t.match(/\bsiguientes\s+(\d{1,2}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/);
  const n = m ? (NUMEROS[m[1]] || Number(m[1])) : 1;
  return Math.max(1, Math.min(20, n || 1));
}

// Si un castigo activo se puede comprobar con las partidas de Riot: { tipo, total }; null si lo quita el admin
const FLASH = 4; // id del hechizo Destello
function reglaDe(a) {
  const tipo = tipoDe(a.nombre, a.detalle);
  const total = partidasDe(a.nombre, a.detalle);
  if ((tipo === "campeon" || tipo === "rol") && a.resultado) return { tipo, total };
  if (/\bsin (flash|destello)\b/.test(plano(a.nombre + " " + a.detalle))) return { tipo: "sinflash", total };
  return null;
}
function cumple(regla, a, m) {
  if (regla.tipo === "campeon") {
    const r = a.resultado;
    return r.id ? m.campeonId === r.id : plano(m.campeon).replace(/[^a-z]/g, "") === plano(r.nombre).replace(/[^a-z]/g, "");
  }
  if (regla.tipo === "rol") {
    const pos = a.resultado.posicion || { top: "TOP", jungla: "JUNGLE", mid: "MIDDLE", adc: "BOTTOM", support: "UTILITY" }[plano(a.resultado.nombre)];
    return Boolean(m.posicion) && m.posicion === pos;
  }
  if (regla.tipo === "sinflash") return Array.isArray(m.hechizos) && !m.hechizos.includes(FLASH);
  return false;
}

const POSICIONES = "https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-clash/global/default/assets/images/position-selector/positions/icon-position-";
// posicion: la de Riot (teamPosition), para comprobar el castigo
const ROLES = [["Top", "top", "TOP"], ["Jungla", "jungle", "JUNGLE"], ["Mid", "middle", "MIDDLE"], ["ADC", "bottom", "BOTTOM"], ["Support", "utility", "UTILITY"]]
  .map(([nombre, icono, posicion]) => ({ nombre, imagen: POSICIONES + icono + ".png", posicion }));
const RULETA_CAMPEONES = 12;
const ESPECTADOR_MS = 3 * 60e3; // si el OBS de otro jugador se reconecta en este rato, la BORRUT SHELL le sale igual
const MAX_BORRUT = 11; // castigos de la BORRUT SHELL, más el premio
const BORRUT_CASTIGOS = [
  ["Solo un campeón", "Juega tu siguiente partida con el campeón que peor se te da (lo elige el chat)."],
  ["Sin sonido", "Juega tu siguiente partida con el juego en silencio."],
  ["Mando del chat", "El chat elige tus objetos durante toda la siguiente partida."],
  ["Cámara fija", "Juega tu siguiente partida con la cámara bloqueada."],
  ["Directo en susurros", "Habla susurrando durante las 3 siguientes partidas."],
  ["Sin flash", "Juega tus 2 siguientes partidas sin Destello."]
];
const REVERSE_MS = 20e3; // la concha devuelta llega a quien la lanzó cuando a su rival ya le ha salido el Reverse // la ruleta enseña unos cuantos; el elegido sale de todos

// Lista de campeones de Data Dragon (nombre en español e imagen). Se renueva cada 12 h
const DDRAGON = "https://ddragon.leagueoflegends.com";
let campeones = { lista: null, hasta: 0, pidiendo: null };
async function pedirCampeones() {
  const get = async url => {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error("Data Dragon: HTTP " + r.status);
    return r.json();
  };
  const version = (await get(DDRAGON + "/api/versions.json"))[0];
  const data = (await get(DDRAGON + "/cdn/" + version + "/data/es_ES/champion.json")).data;
  // id: el número de campeón de Riot (championId), para comprobar el castigo
  return Object.values(data).map(c => ({ nombre: c.name, id: Number(c.key), imagen: DDRAGON + "/cdn/" + version + "/img/champion/" + c.image.full }));
}
async function listaCampeones() {
  if (campeones.lista && campeones.hasta > Date.now()) return campeones.lista;
  if (!campeones.pidiendo) {
    campeones.pidiendo = pedirCampeones().then(lista => {
      campeones = { lista, hasta: Date.now() + 12 * 3600e3, pidiendo: null };
      return lista;
    }, e => {
      campeones.pidiendo = null;
      if (campeones.lista) return campeones.lista; // mejor la de antes que ninguna
      throw e;
    });
  }
  return campeones.pidiendo;
}

// Segunda ruleta: opciones, cuál sale y en qué punto del sector se para
function sortear(tipo, lista) {
  let opciones;
  if (tipo === "rol") opciones = ROLES;
  else {
    const copia = lista.slice();
    opciones = [];
    while (opciones.length < RULETA_CAMPEONES && copia.length) opciones.push(copia.splice(crypto.randomInt(copia.length), 1)[0]);
  }
  return { tipo, opciones, indice: crypto.randomInt(opciones.length), giro: crypto.randomInt(1000) / 1000 };
}
const resultadoDe = sorteo => (sorteo ? sorteo.opciones[sorteo.indice] : null);
// PRZPOINTS que suma o resta un castigo por su nombre («-50» -> -50); 0 si no es de esos
function puntosDe(nombre) {
  const m = String(nombre || "").match(/^\s*([+-])\s*(\d{1,4})(?!\d)/);
  return m ? (m[1] === "-" ? -1 : 1) * Number(m[2]) : 0;
}
// «Campeón Random: Yasuo»
const conResultado = (nombre, r) => (r ? nombre + ": " + r.nombre : nombre);

module.exports = function createSerf({ DB, save, send, readBody, isAdmin, badRequest, audioDir, onResultado = () => {} }) {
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
    for (const c of s.castigos) {
      const i = CASTIGOS_DUO.findIndex(([, detalle]) => detalle === c.detalle);
      if (i === -1) continue;
      if (c.nombre === CASTIGOS_DUO[i][0]) c.nombre = CASTIGOS[i][0];
      c.detalle = CASTIGOS[i][1];
      changed = true;
    }
    for (const j of DB.jugadores) {
      if (!j.id) { j.id = crypto.randomUUID(); changed = true; }
      if (!j.claveJugador) { j.claveJugador = newKey(); changed = true; }
      if (!j.claveObs) { j.claveObs = newKey(); changed = true; }
      if (!Number.isInteger(j.shells)) { j.shells = 0; changed = true; }
    }
    if (!Array.isArray(s.activos)) { s.activos = []; changed = true; }
    if (!s.borrut) {
      s.borrut = {
        clave: newKey(), lanzador: "Arnau 51", lanzamiento: null,
        castigos: BORRUT_CASTIGOS.map(([nombre, detalle]) => ({ id: crypto.randomUUID(), nombre, detalle })),
        premio: { nombre: "Premio legendario", detalle: "Suma PRZPOINTS al momento en la clasificación." }
      };
      changed = true;
    }
    // Quien deja el torneo deja de tener sus castigos
    const antes = s.activos.length;
    s.activos = s.activos.filter(a => playerOf(a.jugador));
    if (s.activos.length !== antes) changed = true;

    for (const c of [...streams]) {
      const j = byObsKey(c.clave);
      if (!j || j.id !== c.jugador) { streams.delete(c); c.res.end(); }
    }
    for (const j of DB.jugadores) sendActive(j.id);
    return changed;
  }

  // Si el enlace se ha filtrado: el anterior deja de ver y oír los avisos
  function changeObsLink(jugador) {
    jugador.claveObs = newKey();
    sync(); // desconecta los OBS que usaban el anterior
  }

  const playerOf = id => DB.jugadores.find(j => j.id === id);
  const isKey = clave => typeof clave === "string" && clave.length >= 32;
  const byPlayerKey = clave => (isKey(clave) ? DB.jugadores.find(j => j.claveJugador === clave) : undefined);
  const byObsKey = clave => (isKey(clave) ? DB.jugadores.find(j => j.claveObs === clave) : undefined);

  function playerById(id) {
    const j = playerOf(id);
    if (!j) throw fail(404, "Ese jugador ya no existe");
    return j;
  }
  function requireObs(clave) {
    const j = byObsKey(clave);
    if (!j) throw fail(403, "Enlace de OBS no válido");
    return j;
  }
  function throwById(id) {
    const l = DB.serf.lanzamientos.find(x => x.id === id);
    if (!l) throw fail(404, "Ese lanzamiento ya no existe");
    return l;
  }
  function requirePlayer(req) {
    const j = byPlayerKey((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
    if (!j) throw fail(401, "Este enlace ya no es válido. Pide uno nuevo al organizador.");
    return j;
  }
  // Nombre del jugador en el torneo: el que le puso el admin o el de su Riot ID
  const shortName = j => j.nombre || j.riotId.slice(0, j.riotId.lastIndexOf("#"));

  /* ---------------------------------------------------- avisos a los OBS */

  const streams = new Set(); // { jugador, clave, obs, res }

  function emitTo(client, tipo, datos) {
    client.res.write("event: " + tipo + "\ndata: " + JSON.stringify(datos) + "\n\n");
  }
  const clients = jugadorId => [...streams].filter(c => c.jugador === jugadorId);
  const emit = (jugadorId, tipo, datos) => clients(jugadorId).forEach(c => emitTo(c, tipo, datos));
  // La animación de la BORRUT SHELL sale en los OBS de todos; lo demás, solo en los de quien la recibe
  const emitLaunch = (l, tipo, datos) => (l.borrut ? [...streams] : clients(l.a.id)).forEach(c =>
    emitTo(c, tipo, tipo === "lanzamiento" && c.jugador !== l.a.id ? Object.assign({ espectador: true }, datos) : datos));
  // OBS de otros jugadores que ya la han enseñado entera (solo en memoria: se repone durante unos minutos)
  const espectadores = new Set(); // "lanzamiento|jugador|obs"
  const espectadorKey = (l, jugadorId, obs) => l.id + "|" + jugadorId + "|" + obs;
  const pendingAsSpectator = (l, jugadorId, obs) => l.borrut && l.a.id !== jugadorId &&
    Date.now() - l.fecha < ESPECTADOR_MS && !espectadores.has(espectadorKey(l, jugadorId, obs));
  const connected = jugadorId => new Set(clients(jugadorId).map(c => c.obs)).size;

  // Identificador de cada OBS. Sin él (OBS sin almacenamiento o página antigua) se comparte uno común
  const obsId = v => (/^[A-Za-z0-9_-]{8,64}$/.test(String(v || "")) ? String(v) : "comun");
  const seen = (l, obs) => Boolean(l.vistos.todos || l.vistos[obs]);

  const activeOf = l => DB.serf.activos.find(a => a.lanzamiento === l.id);
  const activeView = a => ({
    id: a.id, nombre: conResultado(a.nombre, a.resultado), detalle: a.detalle,
    auto: Boolean(reglaDe(a)), progreso: reglaDe(a) && reglaDe(a).total > 1 ? (a.hechas || 0) + "/" + reglaDe(a).total : null,
    imagen: a.resultado ? a.resultado.imagen : null, aegis: tipoDe(a.nombre) === "aegis",
    borrut: Boolean(a.lanzamiento && (DB.serf.lanzamientos.find(l => l.id === a.lanzamiento) || {}).borrut)
  });

  // Sorteo de la segunda ruleta si el castigo lo necesita; null si no. Antes de gastar nada:
  // si no hay lista de campeones, falla aquí
  async function prepararSorteo() {
    try { return await listaCampeones(); } catch { return null; }
  }
  function sorteoPara(castigo, lista) {
    const tipo = tipoDe(castigo.nombre, castigo.detalle);
    if (tipo !== "campeon" && tipo !== "rol") return null;
    if (tipo === "campeon" && !lista) throw fail(503, "No se ha podido cargar la lista de campeones. Prueba otra vez en un momento.");
    return sortear(tipo, lista);
  }

  function obsEvent(l) {
    return {
      id: l.id, de: l.de.nombre, a: l.a.nombre,
      opciones: l.opciones, indice: l.indice, giro: l.giro,
      castigo: l.castigo, audio: Boolean(l.audio), sorteo: l.sorteo || null,
      reverse: Boolean(l.rebote), rebote: Boolean(l.vueltaDe),
      borrut: Boolean(l.borrut), premioIndice: l.borrut ? l.premioIndice : -1, puntos: l.premio || 0, ajuste: l.ajuste || 0
    };
  }
  // En las listas, la concha devuelta se distingue: «Dos (Reverse)»
  const fromName = l => l.de.nombre + (l.vueltaDe ? " (Reverse)" : "");
  // Lo que todavía tiene que salir en un OBS: sus castigos activos sin ver y los Reverse que no ha visto nadie
  const pendingFor = (l, obs) => !seen(l, obs) && !(l.desde > Date.now()) &&
    (activeOf(l) || ((l.rebote || l.borrut || l.ajuste) && !Object.keys(l.vistos).length));
  // Lo que salió en la ruleta, para las listas: «Premio legendario (+100 PRZPOINTS)»
  const resultName = l => (l.premio ? l.castigo.nombre + " (+" + l.premio + " PRZPOINTS)" : conResultado(l.castigo.nombre, resultadoDe(l.sorteo)));

  // Castigos activos del jugador que se pueden enseñar. Los de la ruleta, solo cuando ya ha salido:
  // en ese OBS o, si no se indica ninguno, en cualquiera
  function activeFor(jugadorId, obs) {
    return DB.serf.activos.filter(a => {
      if (a.jugador !== jugadorId) return false;
      const l = a.lanzamiento && DB.serf.lanzamientos.find(x => x.id === a.lanzamiento);
      return !l || (obs ? seen(l, obs) : Object.keys(l.vistos).length > 0);
    }).map(activeView);
  }
  function sendActive(jugadorId) {
    for (const c of clients(jugadorId)) emitTo(c, "pendientes", activeFor(jugadorId, c.obs));
  }

  // Mantiene vivas las conexiones a través de proxies
  setInterval(() => { for (const c of streams) c.res.write(": sigue\n\n"); }, 20e3).unref();

  /* ------------------------------------------------------ reparto diario */

  const madrid = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  function hoyEnMadrid() {
    const p = Object.fromEntries(madrid.formatToParts(new Date()).map(x => [x.type, x.value]));
    return { dia: p.year + "-" + p.month + "-" + p.day, hora: Number(p.hour) };
  }
  function repartoDiario() {
    if (!DB.serf) return;
    const { dia, hora } = hoyEnMadrid();
    // La primera vez, si ya han pasado las 12, el primer reparto es mañana
    if (!DB.serf.ultimoReparto) { DB.serf.ultimoReparto = hora >= HORA_REPARTO ? dia : "-"; save(); }
    if (hora < HORA_REPARTO || DB.serf.ultimoReparto === dia) return;
    // Solo mientras dura el torneo
    const ahora = Date.now();
    if (!(ahora >= Date.parse(DB.config.inicio) && ahora <= Date.parse(DB.config.fin))) return;
    DB.serf.ultimoReparto = dia;
    for (const j of DB.jugadores) j.shells = Math.min(MAX_SHELLS, (j.shells || 0) + 1);
    save();
    console.log("SERF SHELLS: +1 concha a " + DB.jugadores.length + " jugadores (" + dia + ")");
  }
  setTimeout(repartoDiario, 0);
  setInterval(repartoDiario, 60e3).unref();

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
    const j = byObsKey(clave);
    if (!isAdmin(req) && !(j && (l.borrut || j.id === l.a.id))) throw fail(403, "Sin permiso");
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
      jugadores: DB.jugadores.map(j => ({ id: j.id, nombre: shortName(j), tag: j.nombre ? j.riotId : j.riotId.slice(j.riotId.lastIndexOf("#")) })),
      lanzamientos: s.lanzamientos.slice(-15).reverse().map(l => ({
        id: l.id, fecha: l.fecha, de: fromName(l), a: l.a.nombre, activo: Boolean(activeOf(l)), borrut: Boolean(l.borrut),
        // Sin destripes: el castigo no es público hasta que ha salido en algún OBS
        castigo: (!activeOf(l) && !l.borrut && !l.ajuste) || Object.keys(l.vistos).length ? resultName(l) : null
      }))
    };
  }

  function playerView(j) {
    return {
      id: j.id, nombre: shortName(j), riotId: j.riotId,
      shells: j.shells, claveObs: j.claveObs, obsConectados: connected(j.id),
      activos: activeFor(j.id)
    };
  }

  function adminView() {
    const s = DB.serf;
    return {
      activo: s.activo, audio: s.audio, castigos: s.castigos, maxCastigos: MAX_CASTIGOS,
      jugadores: DB.jugadores.map(j => ({
        id: j.id, nombre: shortName(j), riotId: j.riotId, shells: j.shells, claveJugador: j.claveJugador, claveObs: j.claveObs,
        obsConectados: connected(j.id),
        castigos: s.activos.filter(a => a.jugador === j.id).map(a => ({ ...activeView(a), ruleta: Boolean(a.lanzamiento) }))
      })),
      lanzamientos: s.lanzamientos.slice(-50).reverse().map(l => ({
        id: l.id, fecha: l.fecha, de: fromName(l), a: l.a.nombre, borrut: Boolean(l.borrut),
        castigo: { nombre: resultName(l), detalle: l.castigo.detalle },
        audio: l.audio, activo: Boolean(activeOf(l)),
        reactivable: Boolean(playerOf(l.a.id)) && !l.rebote && !l.premio && !l.ajuste, // un Reverse o un premio no se reactiva; no, si el jugador ya no está (o era un lanzamiento entre dúos)
        vistos: Object.keys(l.vistos).length
      })),
      borrut: borrutAdmin()
    };
  }

  /* ----------------------------------------------------- BORRUT SHELL */

  const premioPuntos = () => (DB.config.puntos && typeof DB.config.puntos.premio === "number" ? DB.config.puntos.premio : 100);
  // Ruleta de la BORRUT SHELL: los castigos y el premio en medio
  function borrutOptions() {
    const b = DB.serf.borrut, list = b.castigos.slice();
    const at = Math.ceil(list.length / 2);
    list.splice(at, 0, { nombre: b.premio.nombre, detalle: b.premio.detalle, premio: true });
    return list;
  }
  const borrutLaunch = () => DB.serf.borrut.lanzamiento && DB.serf.lanzamientos.find(l => l.id === DB.serf.borrut.lanzamiento);
  function borrutAdmin() {
    const b = DB.serf.borrut, l = borrutLaunch();
    return {
      lanzador: b.lanzador, clave: b.clave, castigos: b.castigos, premio: b.premio, puntos: premioPuntos(), max: MAX_BORRUT,
      lanzada: l ? { a: l.a.nombre, fecha: l.fecha, resultado: resultName(l), vista: Object.keys(l.vistos).length > 0 } : null
    };
  }
  // Lo que ve Arnau en su página (mismo formato que la de los jugadores)
  function borrutPublic() {
    const v = publicView(), lanzada = Boolean(borrutLaunch());
    return Object.assign(v, {
      activo: !lanzada, borrut: true,
      castigos: borrutOptions().map(c => ({ nombre: c.nombre + (c.premio ? " (+" + premioPuntos() + " PRZPOINTS)" : ""), detalle: c.detalle, premio: Boolean(c.premio) }))
    });
  }
  function borrutMe() {
    const b = DB.serf.borrut;
    return { id: "borrut", nombre: b.lanzador, riotId: "BORRUT SHELL", shells: borrutLaunch() ? 0 : 1, claveObs: null, obsConectados: 0, activos: [] };
  }
  function requireBorrut(req) {
    const clave = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!isKey(clave) || clave !== DB.serf.borrut.clave) throw fail(401, "Este enlace ya no es válido. Pide uno nuevo al organizador.");
    return DB.serf.borrut;
  }

  async function launchBorrut(req, res) {
    requireBorrut(req);
    const body = await readBody(req, BODY_MAX);
    const lista = await prepararSorteo();
    const b = requireBorrut(req), s = DB.serf;

    if (!/^[0-9a-f-]{16,40}$/i.test(String(body.intento || ""))) throw badRequest("Falta el identificador del lanzamiento");
    const repetido = s.lanzamientos.find(l => l.borrut && l.intento === body.intento);
    if (repetido) return send(res, 200, { id: repetido.id, yo: borrutMe() });
    if (borrutLaunch()) throw fail(409, "La BORRUT SHELL ya se ha lanzado: solo hay una en todo el torneo.");
    const target = playerOf(body.objetivo);
    if (!target) throw badRequest("Elige a qué jugador se la lanzas");
    if (body.audio && !s.audio) throw fail(409, "Los audios están desactivados. Quita el audio y vuelve a lanzar.");
    const wav = body.audio ? parseAudio(body.audio) : null;

    const opciones = borrutOptions(), indice = crypto.randomInt(opciones.length), c = opciones[indice];
    const sorteo = c.premio ? null : sorteoPara(c, lista);
    const l = {
      id: crypto.randomUUID(), intento: body.intento, fecha: Date.now(), borrut: true,
      de: { jugador: null, nombre: b.lanzador },
      a: { id: target.id, nombre: shortName(target) },
      opciones: opciones.map(o => o.nombre), indice, giro: crypto.randomInt(1000) / 1000,
      premioIndice: opciones.findIndex(o => o.premio),
      castigo: { nombre: c.nombre, detalle: c.detalle },
      audio: Boolean(wav), vistos: {}, sorteo
    };
    if (wav) {
      fs.mkdirSync(audioDir, { recursive: true });
      fs.writeFileSync(audioFile(l), wav);
    }
    s.lanzamientos.push(l);
    b.lanzamiento = l.id;
    if (c.premio) {
      // Cuenta en la clasificación al momento: va en su historial como una entrada más (letra B en rules.js)
      l.premio = premioPuntos();
      target.partidas.push({ id: "premio-" + l.id, premio: true, win: false, fecha: Date.now(), origen: "premio" });
    } else give(target, l, resultadoDe(sorteo));
    save();
    emitLaunch(l, "lanzamiento", obsEvent(l));
    return send(res, 201, { id: l.id, yo: borrutMe() });
  }

  // Prueba en el OBS de un jugador: ni se guarda ni gasta la BORRUT SHELL
  async function testBorrut(jugador) {
    if (!connected(jugador.id)) throw fail(409, "Ese jugador no tiene ningún OBS conectado.");
    const lista = await prepararSorteo();
    const opciones = borrutOptions(), indice = crypto.randomInt(opciones.length), c = opciones[indice];
    emit(jugador.id, "lanzamiento", {
      id: "prueba-" + crypto.randomUUID(), prueba: true, de: DB.serf.borrut.lanzador, a: shortName(jugador),
      opciones: opciones.map(o => o.nombre), indice, giro: crypto.randomInt(1000) / 1000, audio: false,
      castigo: { nombre: c.nombre, detalle: c.detalle }, sorteo: c.premio ? null : sorteoPara(c, lista),
      borrut: true, premioIndice: opciones.findIndex(o => o.premio), puntos: c.premio ? premioPuntos() : 0
    });
  }

  /* ----------------------------------------------------------- lanzar */

  // Todo lo que va después de leer la petición es síncrono: dos lanzamientos a la vez
  // no pueden gastar la misma concha
  async function launch(req, res) {
    requirePlayer(req); // antes de aceptar un cuerpo grande
    const body = await readBody(req, BODY_MAX);
    const lista = await prepararSorteo();
    const jugador = requirePlayer(req);
    const s = DB.serf;

    if (!/^[0-9a-f-]{16,40}$/i.test(String(body.intento || ""))) throw badRequest("Falta el identificador del lanzamiento");
    // Si se repite la misma petición (doble clic, corte de red…) no se gasta otra concha
    const repetido = s.lanzamientos.find(l => l.intento === body.intento && l.de.jugador === jugador.id);
    if (repetido) return send(res, 200, { id: repetido.id, yo: playerView(jugador) });

    if (!s.activo) throw fail(409, "Los lanzamientos están pausados ahora mismo.");
    if (jugador.shells < 1) throw fail(409, "No te quedan SERF SHELLS.");
    const target = playerOf(body.objetivo);
    if (!target) throw badRequest("Elige a qué jugador se la lanzas");
    if (target.id === jugador.id) throw badRequest("No puedes lanzártela a ti mismo");
    if (body.audio && !s.audio) throw fail(409, "Los audios están desactivados. Quita el audio y vuelve a lanzar.");
    const wav = body.audio ? parseAudio(body.audio) : null;

    const indice = crypto.randomInt(s.castigos.length);
    const reverse = tipoDe(s.castigos[indice].nombre) === "reverse";
    const sorteo = reverse ? null : sorteoPara(s.castigos[indice], lista);
    const vuelta = reverse ? bounce(jugador, target, lista) : null;
    const l = {
      id: crypto.randomUUID(), intento: body.intento, fecha: Date.now(),
      de: { jugador: jugador.id, nombre: shortName(jugador) },
      a: { id: target.id, nombre: shortName(target) },
      opciones: s.castigos.map(c => c.nombre), indice, giro: crypto.randomInt(1000) / 1000,
      castigo: { nombre: s.castigos[indice].nombre, detalle: s.castigos[indice].detalle },
      audio: Boolean(wav), vistos: {}, sorteo
    };
    if (wav) {
      fs.mkdirSync(audioDir, { recursive: true });
      fs.writeFileSync(audioFile(l), wav);
    }
    jugador.shells--;
    s.lanzamientos.push(l);
    if (!reverse) give(target, l, resultadoDe(sorteo));
    if (vuelta) {
      l.rebote = vuelta.id;
      vuelta.vueltaDe = l.id;
      s.lanzamientos.push(vuelta);
      give(jugador, vuelta, resultadoDe(vuelta.sorteo));
      setTimeout(() => {
        if (s.lanzamientos.includes(vuelta)) emit(jugador.id, "lanzamiento", obsEvent(vuelta));
      }, REVERSE_MS).unref();
    }
    save();
    emit(target.id, "lanzamiento", obsEvent(l));
    return send(res, 201, { id: l.id, yo: playerView(jugador) });
  }

  // Reverse: la concha vuelve a quien la lanzó con su propia ruleta, sin la opción Reverse (no rebota otra vez).
  // Nadie gasta conchas ni se le devuelven al anularla. null si no queda ningún otro castigo
  function bounce(autor, rival, lista) {
    const opciones = DB.serf.castigos.filter(c => tipoDe(c.nombre) !== "reverse");
    if (!opciones.length) return null;
    const indice = crypto.randomInt(opciones.length);
    return {
      id: crypto.randomUUID(), intento: null, fecha: Date.now(), desde: Date.now() + REVERSE_MS,
      de: { jugador: null, nombre: shortName(rival) },
      a: { id: autor.id, nombre: shortName(autor) },
      opciones: opciones.map(c => c.nombre), indice, giro: crypto.randomInt(1000) / 1000,
      castigo: { nombre: opciones[indice].nombre, detalle: opciones[indice].detalle },
      audio: false, vistos: {}, sorteo: sorteoPara(opciones[indice], lista)
    };
  }

  // Lo que deja el castigo de un lanzamiento: o PRZPOINTS al momento, o un castigo activo
  function give(jugador, l, resultado) {
    const n = puntosDe(l.castigo.nombre);
    if (!n) return activate(jugador, l.castigo, l.id, resultado);
    l.ajuste = n;
    jugador.partidas.push({ id: "puntos-" + l.id, puntos: n, win: false, fecha: Date.now(), origen: "castigo" });
  }

  function activate(jugador, castigo, lanzamiento, resultado) {
    DB.serf.activos.push({
      id: crypto.randomUUID(), fecha: Date.now(), jugador: jugador.id,
      nombre: castigo.nombre, detalle: castigo.detalle, lanzamiento: lanzamiento || null,
      resultado: resultado || null
    });
  }

  // AEGIS activos del jugador, del más antiguo al más nuevo (los usa server.js al encontrar partidas)
  const aegisOf = jugadorId => DB.serf.activos
    .filter(a => a.jugador === jugadorId && tipoDe(a.nombre) === "aegis")
    .sort((a, b) => a.fecha - b.fecha);
  // Partidas nuevas de Riot de un jugador: cuentan para sus castigos que se pueden comprobar. Cada partida cuenta
  // una vez por castigo y solo si empezó después de que le tocara. Devuelve los nombres de los que ha cumplido
  function checkGames(jugadorId, games) {
    const done = [];
    const sorted = games.filter(m => m.origen === "riot").sort((a, b) => a.empezada - b.empezada);
    for (const a of DB.serf.activos.filter(x => x.jugador === jugadorId)) {
      const regla = reglaDe(a);
      if (!regla) continue;
      for (const m of sorted) {
        if (m.empezada < a.fecha || (a.contadas || []).includes(m.id) || !cumple(regla, a, m)) continue;
        a.contadas = (a.contadas || []).concat(m.id);
        a.hechas = (a.hechas || 0) + 1;
      }
      if ((a.hechas || 0) >= regla.total) { done.push(a.nombre); deactivate(a); }
      else if (a.hechas) sendActive(jugadorId);
    }
    return done;
  }

  // Castigo cumplido: deja de estar activo (quien llama guarda)
  function finish(id) {
    const a = DB.serf.activos.find(x => x.id === id);
    if (a) deactivate(a);
  }

  // Deja de estar activo y, si su animación estaba saliendo o por salir en algún OBS, se corta
  function deactivate(a) {
    DB.serf.activos = DB.serf.activos.filter(x => x !== a);
    if (a.lanzamiento) {
      const l = DB.serf.lanzamientos.find(x => x.id === a.lanzamiento);
      if (l) emitLaunch(l, "cancelado", { id: l.id });
      else emit(a.jugador, "cancelado", { id: a.lanzamiento });
    }
    sendActive(a.jugador);
  }

  // Aviso de prueba: ni gasta conchas ni se guarda
  async function testObs(jugador) {
    if (!connected(jugador.id)) throw fail(409, "No hay ningún OBS conectado. Añade el enlace de OBS como «Navegador» en OBS y vuelve a probar.");
    const lista = await prepararSorteo();
    const s = DB.serf, indice = crypto.randomInt(s.castigos.length);
    emit(jugador.id, "lanzamiento", {
      id: "prueba-" + crypto.randomUUID(), prueba: true, de: "El organizador", a: shortName(jugador),
      opciones: s.castigos.map(c => c.nombre), indice, giro: 0.5,
      castigo: { nombre: s.castigos[indice].nombre, detalle: s.castigos[indice].detalle }, audio: false,
      sorteo: sorteoPara(s.castigos[indice], lista),
      reverse: tipoDe(s.castigos[indice].nombre) === "reverse"
    });
  }

  function openStream(req, res, clave, obs) {
    const jugador = requireObs(clave);
    // Si hay demasiadas se cierra la más antigua: algunos proxies (Live Server) dejan conexiones muertas al recargar
    const abiertas = clients(jugador.id);
    if (abiertas.length >= MAX_STREAMS) { streams.delete(abiertas[0]); abiertas[0].res.end(); }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store",
      Connection: "keep-alive", "X-Accel-Buffering": "no"
    });
    const client = { jugador: jugador.id, clave, obs, res };
    streams.add(client);
    res.on("close", () => streams.delete(client));
    res.on("error", () => streams.delete(client));
    res.write("retry: 3000\n\n");
    emitTo(client, "pendientes", activeFor(jugador.id, obs));
    DB.serf.lanzamientos
      .filter(l => l.a.id === jugador.id && pendingFor(l, obs))
      .forEach(l => emitTo(client, "lanzamiento", obsEvent(l)));
    DB.serf.lanzamientos
      .filter(l => pendingAsSpectator(l, jugador.id, obs))
      .forEach(l => emitTo(client, "lanzamiento", Object.assign({ espectador: true }, obsEvent(l))));
  }

  /* --------------------------------------------------------- rutas web */

  const lastTest = new Map(); // jugador -> último aviso de prueba

  async function handlePublic(req, res, pathname) {
    const route = req.method + " " + pathname.slice("/api/serf/".length);
    const query = new URL("http://localhost" + req.url).searchParams;

    if (route === "GET estado") return send(res, 200, publicView());
    if (route === "GET borrut/estado") return send(res, 200, borrutPublic());
    if (route === "GET borrut/yo") { requireBorrut(req); return send(res, 200, borrutMe()); }
    if (route === "POST borrut/lanzar") return launchBorrut(req, res);
    if (route === "GET yo") return send(res, 200, playerView(requirePlayer(req)));
    if (route === "POST lanzar") return launch(req, res);

    if (route === "POST probar") {
      const jugador = requirePlayer(req);
      if (Date.now() - (lastTest.get(jugador.id) || 0) < 5000) throw fail(429, "Espera unos segundos antes de volver a probar.");
      await testObs(jugador);
      lastTest.set(jugador.id, Date.now());
      return send(res, 200, { ok: true });
    }

    if (route === "GET obs") {
      const jugador = requireObs(query.get("k"));
      return send(res, 200, { nombre: shortName(jugador), riotId: jugador.riotId }); // riotId: para el widget de rango
    }
    if (route === "GET obs/eventos") return openStream(req, res, query.get("k"), obsId(query.get("o")));
    if (route === "POST obs/visto") {
      const body = await readBody(req);
      const jugador = requireObs(body.k);
      const l = throwById(body.id), obs = obsId(body.o);
      if (l.borrut && l.a.id !== jugador.id) {
        espectadores.add(espectadorKey(l, jugador.id, obs));
        return send(res, 200, { ok: true });
      }
      if (l.a.id !== jugador.id) throw fail(403, "Sin permiso");
      if (!seen(l, obs) && Object.keys(l.vistos).length < 30) {
        l.vistos[obs] = Date.now();
        save();
      }
      sendActive(jugador.id);
      return send(res, 200, { ok: true });
    }

    // El OBS acaba de enseñar el resultado de la ruleta: momento de clipear el directo (una vez por lanzamiento)
    if (route === "POST obs/resultado") {
      const body = await readBody(req);
      const jugador = requireObs(body.k);
      const l = throwById(body.id);
      if (l.a.id !== jugador.id) throw fail(403, "Sin permiso");
      if (!l.clip) {
        l.clip = Date.now();
        save();
        const r = resultadoDe(l.sorteo);
        try {
          onResultado({
            id: l.id, twitch: jugador.twitch || null, a: l.a.nombre, de: l.de.nombre,
            castigo: l.castigo.nombre, resultado: r ? r.nombre : undefined,
            borrut: Boolean(l.borrut), premio: l.premio || 0, ajuste: l.ajuste || 0,
            reverse: Boolean(l.rebote), rebote: Boolean(l.vueltaDe)
          });
        } catch (e) { console.error("Aviso de clip: " + e.message); }
      }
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

    if (what === "borrut") {
      const b = s.borrut;
      if (!id && method === "PUT") {
        const clean = (v, max) => String(v || "").trim().slice(0, max);
        if (body.lanzador !== undefined) {
          const lanzador = clean(body.lanzador, 24);
          if (!lanzador) throw badRequest("Pon el nombre de quien la lanza");
          b.lanzador = lanzador;
        }
        if (body.castigos !== undefined) {
          if (!Array.isArray(body.castigos)) throw badRequest("Faltan los castigos");
          const list = body.castigos.map(c => ({ id: crypto.randomUUID(), nombre: clean(c && c.nombre, 22), detalle: clean(c && c.detalle, 140) }));
          if (list.some(c => !c.nombre)) throw badRequest("Todos los castigos necesitan un nombre");
          if (list.length < 1 || list.length > MAX_BORRUT) throw badRequest("La BORRUT SHELL necesita entre 1 y " + MAX_BORRUT + " castigos");
          b.castigos = list;
        }
        if (body.premio !== undefined) {
          const nombre = clean(body.premio && body.premio.nombre, 22);
          if (!nombre) throw badRequest("El premio necesita un nombre");
          b.premio = { nombre, detalle: clean(body.premio.detalle, 140) };
        }
        if (body.puntos !== undefined) {
          if (!Number.isInteger(body.puntos) || body.puntos < 1 || body.puntos > 1000) throw badRequest("Los PRZPOINTS del premio tienen que ser un número entre 1 y 1000");
          DB.config.puntos = Object.assign({}, DB.config.puntos, { premio: body.puntos });
        }
        return done();
      }
      if (id === "enlace" && method === "POST") {
        b.clave = newKey();
        return done();
      }
      if (id === "probar" && method === "POST") {
        await testBorrut(playerById(body.jugador));
        return send(res, 200, adminView());
      }
    }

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
      const jugador = playerById(id);
      if (sub === "shells") {
        // Se suma o resta sobre el saldo real: no pisa un lanzamiento hecho mientras tanto
        if (!Number.isInteger(body.cambio) || Math.abs(body.cambio) > MAX_SHELLS) throw badRequest("Cantidad no válida");
        jugador.shells = Math.max(0, Math.min(MAX_SHELLS, jugador.shells + body.cambio));
        return done();
      }
      if (sub === "enlace-obs") {
        changeObsLink(jugador);
        return done();
      }
      if (sub === "enlace") {
        jugador.claveJugador = newKey();
        changeObsLink(jugador); // con el enlace personal anterior se podía copiar el de OBS
        return done();
      }
      if (sub === "probar") {
        await testObs(jugador);
        return send(res, 200, adminView());
      }
    }

    // Dar un castigo a un jugador
    if (what === "activos" && !id && method === "POST") {
      const jugador = playerById(body.jugador);
      const nombre = String(body.nombre || "").trim().slice(0, 22), detalle = String(body.detalle || "").trim().slice(0, 140);
      if (!nombre) throw badRequest("El castigo necesita un nombre");
      // «-50» y parecidos: se restan (o suman) al momento. Se deshace con «Quitar» en sus partidas
      const n = puntosDe(nombre);
      if (n) {
        jugador.partidas.push({ id: "puntos-" + crypto.randomUUID(), puntos: n, win: false, fecha: Date.now(), origen: "castigo" });
        return done();
      }
      // Sin ruleta en OBS, pero el campeón o el rol se sortea igual
      const sorteo = sorteoPara({ nombre, detalle }, tipoDe(nombre, detalle) === "campeon" ? await prepararSorteo() : null);
      if (s.activos.filter(a => a.jugador === jugador.id).length >= MAX_ACTIVOS) throw fail(409, "Ese jugador ya tiene " + MAX_ACTIVOS + " castigos activos. Quita alguno antes.");
      activate(jugador, { nombre, detalle }, null, resultadoDe(sorteo));
      sendActive(jugador.id);
      return done();
    }

    if (what === "activos" && id && method === "DELETE") {
      const a = s.activos.find(x => x.id === id);
      if (!a) throw fail(404, "Ese castigo ya no está activo");
      deactivate(a);
      return done();
    }

    if (what === "lanzamientos" && id) {
      const l = throwById(id), a = activeOf(l);
      if (!sub && method === "PUT") {
        if (typeof body.activo !== "boolean") throw badRequest("Falta el estado");
        if (a && !body.activo) deactivate(a);
        if (!a && body.activo && (l.rebote || l.premio || l.ajuste)) throw badRequest("Ese lanzamiento no dejó castigo que reactivar");
        if (!a && body.activo) {
          const jugador = playerById(l.a.id);
          activate(jugador, l.castigo, l.id, resultadoDe(l.sorteo));
          for (const c of clients(jugador.id)) if (pendingFor(l, c.obs)) emitTo(c, "lanzamiento", obsEvent(l));
          sendActive(jugador.id);
        }
        return done();
      }
      if (!sub && method === "DELETE") {
        // Anular un Reverse anula también la concha devuelta
        const vuelta = l.rebote && s.lanzamientos.find(x => x.id === l.rebote);
        for (const x of vuelta ? [l, vuelta] : [l]) {
          deleteAudio(x);
          s.lanzamientos = s.lanzamientos.filter(y => y !== x);
          const autor = x.de.jugador && playerOf(x.de.jugador);
          if (autor) autor.shells = Math.min(MAX_SHELLS, autor.shells + 1);
          // La BORRUT SHELL vuelve a estar disponible
          if (x.borrut && s.borrut.lanzamiento === x.id) s.borrut.lanzamiento = null;
          // Y se deshacen el premio o los PRZPOINTS que diera
          const t = x.a.id && playerOf(x.a.id);
          if (t) t.partidas = t.partidas.filter(m => m.id !== "premio-" + x.id && m.id !== "puntos-" + x.id);
          const ax = activeOf(x);
          if (ax) deactivate(ax);
          if (x.a.id) emitLaunch(x, "cancelado", { id: x.id });
        }
        return done();
      }
      if (sub === "audio" && method === "DELETE") {
        deleteAudio(l);
        emitLaunch(l, "silenciar", { id: l.id });
        return done();
      }
    }

    throw fail(404, "No encontrado");
  }

  if (sync()) save();
  return { sync, changeObsLink, handlePublic, handleAdmin, aegisOf, finish, checkGames };
};
