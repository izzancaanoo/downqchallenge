/*
 * Servidor del DownQChallenge. Sin dependencias: solo Node.js 22 o superior.
 *
 *   node server.js
 *
 * - Sirve la web, que está en public/ (es lo único que se reparte).
 * - Guarda torneo y jugadores en data/torneo.json.
 * - Panel de admin protegido con la contraseña de .env (ADMIN_PASSWORD).
 * - Cada SYNC_MINUTES consulta la API de Riot y añade las partidas clasificatorias
 *   Solo/Duo que cada jugador ha jugado dentro del plazo.
 *
 * Configuración en .env (ver .env.example).
 */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const Rules = require("./public/js/rules.js");
const createSerf = require("./serf.js");
const createTwitch = require("./twitch.js");
const createClipper = require("./clipper.js");
const createMusica = require("./musica.js");
const createRecopilatorio = require("./recopilatorio.js");

const ROOT = __dirname;
const WEB = path.join(ROOT, "public");
loadEnv(path.join(ROOT, ".env"));

const PORT = Number(process.env.PORT) || 3000;
// En Railway la web recibe las visitas desde fuera; en tu ordenador solo se abre para ti
const EN_RAILWAY = Boolean(process.env.RAILWAY_PROJECT_ID);
const HOST = process.env.HOST || (EN_RAILWAY ? "0.0.0.0" : "127.0.0.1");
// Datos que tienen que sobrevivir a las actualizaciones: en Railway, el volumen
const VOLUMEN = process.env.RAILWAY_VOLUME_MOUNT_PATH || "";
const DATA_DIR = path.resolve(process.env.DATA_DIR || VOLUMEN || path.join(ROOT, "data"));
const SIN_VOLUMEN = EN_RAILWAY && !VOLUMEN;
// En Railway no hay .env: la clave que se pega en el panel se guarda en el volumen y manda sobre la variable
const KEY_FILE = path.join(DATA_DIR, "clave-riot.txt");
let RIOT_KEY = ((EN_RAILWAY && readText(KEY_FILE)) || process.env.RIOT_API_KEY || "").trim(); // se puede cambiar desde el panel de admin
const ENV_FILE = path.join(ROOT, ".env");
const DEV_KEY_HOURS = 24; // las claves de desarrollo caducan 24 h después de generarlas
const RIOT_REGION = (process.env.RIOT_REGION || "europe").trim(); // europe, americas, asia, sea
// Solo para pruebas: apunta a un servidor falso en vez de a Riot
const RIOT_BASE = (process.env.RIOT_API_URL || "https://" + RIOT_REGION + ".api.riotgames.com").replace(/\/+$/, "");
const RIOT_PLATFORM = (process.env.RIOT_PLATFORM || "euw1").trim(); // euw1, eun1, na1, kr…
const RIOT_PLATFORM_BASE = (process.env.RIOT_API_URL || "https://" + RIOT_PLATFORM + ".api.riotgames.com").replace(/\/+$/, "");
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
// Ranking en pausa: no se buscan partidas en Riot, así que nadie suma ni pierde PRZPOINTS. No se borra nada.
// Al volver a ponerlo a false, la primera búsqueda recoge también las jugadas durante la pausa (hasta la fecha de fin).
const RANKING_PAUSADO = true;
const SYNC_MINUTES = Math.max(2, Number(process.env.SYNC_MINUTES) || 10);
const DATA_FILE = path.join(DATA_DIR, "torneo.json");

const RANKED_SOLO_DUO = 420; // queueId de clasificatoria Solo/Duo
const SESSION_HOURS = 12;

/* ---------------------------------------------------------------- .env */

function readText(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

function loadEnv(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m || line.trim().startsWith("#")) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    // El archivo .env manda: así no se cuelan copias viejas que VS Code mete en sus terminales
    process.env[m[1]] = v;
  }
}

/* ------------------------------------------------------------ almacén */

function defaultData() {
  return {
    config: {
      inicio: "2026-12-21T17:00:00+01:00",
      fin: "2026-12-28T17:00:00+01:00",
      puntos: Object.assign({}, Rules.DEFAULTS)
    },
    jugadores: [],
    sincronizado: null,
    ultimoError: null
  };
}

/*
 * Hasta ahora el torneo era por parejas: cada miembro pasa a ser un jugador con su Riot ID, su enlace personal
 * de SERF SHELLS y el saldo de conchas que tenía su dúo. Las partidas no se copian, porque solo contaban las
 * jugadas juntos: la próxima búsqueda trae las de cada uno. Antes se guarda una copia en torneo-parejas.json.
 */
function migrateFromPairs(d) {
  if (!Array.isArray(d.parejas)) return false;
  const backup = path.join(DATA_DIR, "torneo-parejas.json");
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, JSON.stringify(d, null, 2));
  d.jugadores = [];
  for (const p of d.parejas) {
    for (const j of p.jugadores || []) {
      d.jugadores.push({
        id: j.id || crypto.randomUUID(), riotId: j.riotId, puuid: j.puuid || null,
        partidas: [], ignoradas: [], posAnterior: null,
        claveJugador: j.claveJugador, shells: Number.isInteger(p.shells) ? p.shells : 0
        // El enlace de OBS era del dúo: serf.js le crea uno nuevo a cada jugador
      });
    }
  }
  const s = d.serf;
  if (s) {
    const ids = new Set(d.jugadores.map(j => j.id));
    // Un castigo activo de un dúo pasa a ser uno por cada jugador que lo tenía
    s.activos = (s.activos || []).flatMap(a => (a.jugadores || []).filter(id => ids.has(id)).map(id => ({
      id: crypto.randomUUID(), fecha: a.fecha, jugador: id, nombre: a.nombre, detalle: a.detalle, lanzamiento: null
    })));
    // Los lanzamientos entre dúos quedan solo como historial: no se vuelven a enseñar en OBS
    s.lanzamientos = (s.lanzamientos || []).map(l => Object.assign({}, l, {
      de: { jugador: l.de.jugador, nombre: l.de.nombre },
      a: { id: null, nombre: l.a.pareja },
      vistos: { todos: l.fecha }
    }));
  }
  delete d.parejas;
  console.log("Datos pasados de parejas a jugadores. Copia de antes del cambio: " + backup);
  return true;
}

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    const migrated = migrateFromPairs(d);
    d.config = Object.assign(defaultData().config, d.config);
    d.jugadores = Array.isArray(d.jugadores) ? d.jugadores : [];
    d.jugadores.forEach(j => {
      j.partidas = Array.isArray(j.partidas) ? j.partidas : [];
      j.ignoradas = Array.isArray(j.ignoradas) ? j.ignoradas : [];
    });
    if (migrated) saveData(d);
    return d;
  } catch (e) {
    if (e.code !== "ENOENT") {
      console.error("No se pudo leer " + DATA_FILE + ": " + e.message);
      process.exit(1); // mejor parar que sobrescribir datos buenos con un archivo vacío
    }
    const d = defaultData();
    saveData(d);
    return d;
  }
}

function saveData(d) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2));
  fs.renameSync(tmp, DATA_FILE); // escritura atómica
}

// Todo el estado vive en memoria y se guarda tras cada cambio. Los cambios son síncronos,
// así que nunca se pisan entre sí aunque haya una sincronización en marcha.
const DB = load();
const save = () => saveData(DB);

// SERF SHELLS: saldo, enlaces secretos, lanzamientos y avisos en directo para OBS
const serf = createSerf({
  DB, save, send, readBody, isAdmin, badRequest,
  audioDir: path.join(DATA_DIR, "audios"),
  // El OBS ha enseñado el resultado de una concha: DownQClipper clipea el directo de quien la recibe
  onResultado: concha => clipper.avisarConcha(concha)
});

// Directos de Twitch de los inscritos (se consulta cada minuto)
const twitch = createTwitch({ dataDir: DATA_DIR, getLogins: () => DB.jugadores.map(j => j.twitch) });
// Clips automáticos del bot DownQClipper (ver clipper.js)
const clipper = createClipper({
  dataDir: DATA_DIR,
  getPlayers: () => DB.jugadores.map(j => ({ twitch: j.twitch, nombre: displayName(j), riotId: j.riotId }))
});

// DownQMusic: widget de OBS con la canción que suena en el DownQ Client de cada jugador (ver musica.js)
const musica = createMusica({ dataDir: DATA_DIR, getPlayers: () => DB.jugadores, send, readBody });

// Vídeo diario con los mejores clips, que se descarga desde el panel (ver recopilatorio.js)
const recopilatorio = createRecopilatorio({ dataDir: DATA_DIR, send });

// Lo que se enseña del directo de un jugador: null si no tiene canal
function streamView(j) {
  if (!j.twitch) return null;
  const l = j.descalificado ? null : twitch.live(j.twitch); // un descalificado no sale en directo
  return { canal: j.twitch, directo: Boolean(l), espectadores: l ? l.espectadores : 0, titulo: l ? l.titulo : "", foto: twitch.foto(j.twitch) };
}

// Una letra por partida (ver js/rules.js): V/D, o G/P si se jugó con el castigo AEGIS
// y B para el premio de la BORRUT SHELL, que no es una partida
// y (n) para los castigos que suman o restan PRZPOINTS de golpe
const letter = m => (m.premio ? "B" : m.puntos ? "(" + m.puntos + ")" : m.aegis ? (m.win ? "G" : "P") : (m.win ? "V" : "D"));
function history(j) {
  return j.partidas.slice().sort((a, b) => a.fecha - b.fecha).map(letter).join("");
}
// Para las apps que aún no conocen G y P: los mismos PRZPOINTS con solo V y D
// (una victoria doble cuenta como dos victorias y una derrota protegida no aparece). El premio, como las
// victorias que más se le acercan
const legacyHistory = hist => {
  const cfg = Rules.config(DB.config.puntos);
  // Los (n) positivos, como victorias; los negativos no se pueden escribir con V y D: no aparecen
  const wins = n => "V".repeat(Math.max(0, Math.round(n / cfg.victoria)));
  // Las placements: la victoria, como las victorias que más se le acercan; la derrota no aparece
  let played = 0;
  return hist.replace(/\([+-]?\d+\)|[VDGPB]/g, r => {
    if (/^[VDGP]$/.test(r) && played++ < cfg.placements) return r === "V" || r === "G" ? wins(cfg.victoriaPlacement * (r === "G" ? 2 : 1)) : "";
    return r === "G" ? "VV" : r === "P" ? "" : r === "B" ? wins(cfg.premio) : r.charAt(0) === "(" ? wins(Number(r.slice(1, -1))) : r;
  });
};

// Sin los descalificados: ellos no tienen puesto
function ranked() {
  const cfg = DB.config.puntos;
  return DB.jugadores.filter(j => !j.descalificado)
    .map(j => Object.assign({ jugador: j }, Rules.simulate(history(j), cfg)))
    .sort(Rules.compare(cfg));
}

function positions() {
  const out = {};
  ranked().forEach((t, i) => { out[t.jugador.id] = i + 1; });
  return out;
}

// Al descalificar (o readmitir) a alguien los demás cambian de puesto sin haber jugado: que no salga como ▲ o ▼
function setDescalificado(j, si) {
  const antes = positions();
  j.descalificado = si;
  const ahora = positions();
  for (const x of DB.jugadores) {
    if (x.posAnterior && antes[x.id] && ahora[x.id]) x.posAnterior += ahora[x.id] - antes[x.id];
  }
  j.posAnterior = null;
}

function splitRiotId(riotId) {
  const i = riotId.lastIndexOf("#");
  return { gameName: riotId.slice(0, i), tagLine: riotId.slice(i + 1) };
}

// Nombre con el que sale el jugador en toda la web: el que le pone el admin o, si no tiene, el de su Riot ID
function displayName(j) {
  return j.nombre || splitRiotId(j.riotId).gameName;
}

// Lo que ve cualquiera: mismo formato que js/data.js
function publicView() {
  const pos = positions();
  return {
    config: DB.config,
    sincronizado: DB.sincronizado,
    cadaMinutos: SYNC_MINUTES,
    jugadores: DB.jugadores.map(j => {
      const r = splitRiotId(j.riotId);
      return {
        nombre: displayName(j), tag: "#" + r.tagLine, riotId: j.riotId,
        twitch: streamView(j),
        // Sin historial, las apps que aún no conocen «descalificado» lo dejan al final y no quita el puesto a nadie
        partidas: j.descalificado ? "" : legacyHistory(history(j)),
        historial: j.descalificado ? "" : history(j),
        descalificado: Boolean(j.descalificado),
        cambio: j.posAnterior && pos[j.id] ? j.posAnterior - pos[j.id] : 0
      };
    })
  };
}

function adminView() {
  const cfg = DB.config.puntos;
  return {
    sinVolumen: SIN_VOLUMEN,
    riotConfigurado: Boolean(RIOT_KEY),
    clave: keyInfo(),
    twitch: twitch.adminView(),
    clipper: clipper.adminView(),
    recopilatorios: recopilatorio.adminView(),
    riotClave: keyState,
    region: RIOT_REGION,
    cadaMinutos: SYNC_MINUTES,
    sincronizando: Boolean(syncing),
    sincronizado: DB.sincronizado,
    ultimoError: DB.ultimoError,
    config: DB.config,
    jugadores: ranked().concat(DB.jugadores.filter(j => j.descalificado).map(j => Object.assign({ jugador: j }, Rules.simulate(history(j), cfg)))).map((t, i) => {
      const j = t.jugador;
      return {
        id: j.id,
        puesto: j.descalificado ? null : i + 1,
        descalificado: Boolean(j.descalificado),
        nombre: displayName(j),
        apodo: j.nombre || "",
        riotId: j.riotId,
        twitch: streamView(j),
        clipper: clipper.channelView(j.twitch),
        vinculado: Boolean(j.puuid),
        rango: t.division ? t.tier + " " + t.division : t.tier,
        tier: t.tier,
        pts: t.pts, v: t.v, d: t.d, enRiesgo: t.enRiesgo,
        partidas: j.partidas.slice().sort((a, b) => b.fecha - a.fecha)
      };
    }),
    puntos: cfg
  };
}

/* ------------------------------------------------------------ API Riot */

// Estado de la clave según la última respuesta de Riot: sin-comprobar | ok | rechazada
let keyState = "sin-comprobar";

// Límite de la clave personal: 20 peticiones/s y 100 cada 2 min. Dejamos margen.
const LIMITS = [{ n: 18, ms: 1000 }, { n: 95, ms: 120000 }];
const stamps = [];
let pausedUntil = 0;

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function acquire() {
  for (;;) {
    const now = Date.now();
    while (stamps.length && stamps[0] <= now - 120000) stamps.shift();
    let wait = Math.max(0, pausedUntil - now);
    for (const l of LIMITS) {
      const inWindow = stamps.filter(t => t > now - l.ms);
      if (inWindow.length >= l.n) wait = Math.max(wait, inWindow[inWindow.length - l.n] + l.ms - now + 5);
    }
    if (!wait) { stamps.push(now); return; }
    await sleep(wait);
  }
}

// host: "region" (cuentas y partidas: europe…) o "plataforma" (rangos e invocador: euw1…)
async function riot(pathAndQuery, host) {
  if (!RIOT_KEY) throw new Error("Falta RIOT_API_KEY en .env");
  const base = host === "plataforma" ? RIOT_PLATFORM_BASE : RIOT_BASE;
  for (let attempt = 0; attempt < 4; attempt++) {
    await acquire();
    let res;
    try {
      res = await fetch(base + pathAndQuery, {
        headers: { "X-Riot-Token": RIOT_KEY },
        signal: AbortSignal.timeout(15000)
      });
    } catch (e) {
      if (attempt === 3) throw new Error("No se pudo contactar con Riot (" + e.message + ")");
      await sleep(2000);
      continue;
    }
    if (res.status === 429) {
      pausedUntil = Date.now() + (Number(res.headers.get("retry-after")) || 10) * 1000;
      continue;
    }
    if (res.status === 401 || res.status === 403) keyState = "rechazada";
    else if (res.status < 500) keyState = "ok";
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403) throw new Error("Riot rechazó la clave (" + res.status + "): revisa o renueva RIOT_API_KEY");
    if (res.status >= 500) { await sleep(3000); continue; }
    if (!res.ok) throw new Error("Riot respondió " + res.status);
    return res.json();
  }
  throw new Error("Riot no responde (demasiados reintentos)");
}

// Caché en memoria con caducidad, para no repetir peticiones al recargar un perfil
const memo = new Map();
async function cached(key, ttlMs, fn) {
  const hit = memo.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const epoch = idsEpoch;
  const value = await fn();
  // No se recuerda un «no existe» (pudo ser una errata) ni lo pedido antes de cambiar de aplicación de Riot
  if (value === null || epoch !== idsEpoch) return value;
  memo.set(key, { value, until: Date.now() + ttlMs });
  if (memo.size > 2000) memo.delete(memo.keys().next().value);
  return value;
}

// Las partidas terminadas no cambian nunca: se guardan en disco y no se vuelven a pedir
const MATCH_DIR = path.join(DATA_DIR, "partidas");
async function getMatch(id) {
  if (!/^[A-Z0-9]+_\d+$/.test(id)) return null;
  const file = path.join(MATCH_DIR, id + ".json");
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const epoch = idsEpoch;
  const m = await riot("/lol/match/v5/matches/" + encodeURIComponent(id));
  if (m && m.info && m.info.gameEndTimestamp && epoch === idsEpoch) {
    fs.mkdirSync(MATCH_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(m));
  }
  return m;
}

async function resolveAccount(riotId) {
  const { gameName, tagLine } = splitRiotId(riotId);
  return cached("acc:" + riotId.toLowerCase(), 24 * 3600e3, () =>
    riot("/riot/account/v1/accounts/by-riot-id/" + encodeURIComponent(gameName) + "/" + encodeURIComponent(tagLine)));
}

async function resolvePuuid(riotId) {
  const acc = await resolveAccount(riotId);
  if (!acc) throw new Error("No existe la cuenta " + riotId);
  return acc.puuid;
}

/*
 * Riot cifra los PUUID de forma distinta para cada aplicación: los guardados con la clave de desarrollo
 * no sirven con la personal (responde 400). Cuando la clave cambia se prueba uno de los guardados y, si
 * ya no vale, se olvidan todos (y las partidas en caché, que también los llevan) y se vuelven a pedir.
 * El historial que da PRZPOINTS no depende de los PUUID, así que no se toca.
 */
let idsEpoch = 0; // sube cada vez que se olvidan: lo que se pidió antes se descarta
let adopting = null;

const keyPrint = key => crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);

function adoptKey() {
  if (!adopting) adopting = doAdoptKey().finally(() => { adopting = null; });
  return adopting;
}

async function doAdoptKey() {
  while (RIOT_KEY && DB.huellaClave !== keyPrint(RIOT_KEY)) {
    const key = RIOT_KEY;
    const linked = DB.jugadores.find(j => j.puuid);
    let valid = false;
    if (linked) {
      await acquire();
      const res = await fetch(RIOT_BASE + "/riot/account/v1/accounts/by-puuid/" + encodeURIComponent(linked.puuid), {
        headers: { "X-Riot-Token": key }, signal: AbortSignal.timeout(15000)
      });
      if (res.status !== 400 && res.status !== 404 && !res.ok) throw new Error("Riot respondió " + res.status + " al comprobar las cuentas vinculadas");
      valid = res.status !== 400;
    }
    if (key !== RIOT_KEY) continue; // se ha vuelto a cambiar la clave mientras tanto
    if (!valid) {
      idsEpoch++;
      memo.clear();
      fs.rmSync(MATCH_DIR, { recursive: true, force: true });
      DB.jugadores.forEach(j => {
        j.puuid = null;
        for (const a of j.cuentasAnteriores || []) { a.puuid = null; a.cerrada = false; } // la próxima búsqueda las vuelve a vincular
      });
      if (linked) console.log("La clave es de otra aplicación de Riot: se vuelven a vincular las cuentas.");
    }
    DB.huellaClave = keyPrint(key);
    save();
  }
}

// Vincula las cuentas que falten. Devuelve los errores, sin parar por uno
async function relink() {
  const errors = [];
  for (const { id, riotId } of DB.jugadores.filter(j => !j.puuid).map(j => ({ id: j.id, riotId: j.riotId }))) {
    const epoch = idsEpoch;
    try {
      const puuid = await resolvePuuid(riotId);
      const j = DB.jugadores.find(x => x.id === id && x.riotId === riotId);
      if (j && !j.puuid && epoch === idsEpoch) { j.puuid = puuid; save(); }
    } catch (e) { errors.push(e.message); }
  }
  return errors;
}

async function matchIds(puuid, startSec, endSec) {
  const ids = [];
  for (let start = 0; ; start += 100) {
    const page = await riot("/lol/match/v5/matches/by-puuid/" + encodeURIComponent(puuid) + "/ids?queue=" + RANKED_SOLO_DUO +
      "&type=ranked&startTime=" + startSec + "&endTime=" + endSec + "&start=" + start + "&count=100");
    if (!page || !page.length) break;
    ids.push(...page);
    if (page.length < 100) break;
  }
  return ids;
}

/* ------------------------------------------------------ sincronización */

let syncing = null;

function sync() {
  if (!syncing) syncing = doSync().finally(() => { syncing = null; });
  return syncing;
}

// Una partida empezada con la cuenta anterior puede terminar (y salir en Riot) después del cambio de cuenta
const MARGEN_CUENTA = 2 * 3600e3;

/*
 * Consulta Riot sin tocar DB; devuelve lo encontrado para mezclarlo al final.
 * Si al jugador le han cambiado la cuenta, la nueva cuenta desde el cambio (j.desde) y las anteriores
 * (j.cuentasAnteriores) hasta el suyo, por si les quedaba alguna partida sin recoger.
 */
async function scanPlayer(snapshot, ini, fin) {
  const puuid = snapshot.puuid || await resolvePuuid(snapshot.riotId);
  const found = { puuid, nuevas: [], ignoradas: [], anteriores: [], errores: [] };
  const known = new Set(snapshot.partidas.map(m => m.id).concat(snapshot.ignoradas || []));
  await scanAccount(puuid, Math.max(ini, snapshot.desde || 0), fin, known, found);
  for (const a of snapshot.cuentasAnteriores || []) {
    if (a.cerrada) continue;
    try {
      const cerrada = Date.now() > a.hasta + MARGEN_CUENTA; // ya no puede faltar nada: no se vuelve a preguntar
      const anterior = a.puuid || await resolvePuuid(a.riotId);
      await scanAccount(anterior, Math.max(ini, a.desde || 0), Math.min(fin, a.hasta), known, found);
      found.anteriores.push({ hasta: a.hasta, puuid: anterior, cerrada });
    } catch (e) { found.errores.push(a.riotId + " (cuenta anterior de " + snapshot.riotId + "): " + e.message); }
  }
  return found;
}

async function scanAccount(puuid, desde, hasta, known, found) {
  if (desde >= hasta) return;
  const candidates = (await matchIds(puuid, Math.floor(desde / 1000), Math.floor(hasta / 1000))).filter(id => !known.has(id));

  for (const id of candidates) {
    const m = await getMatch(id);
    if (!m || !m.info) continue;
    const me = m.info.participants.find(x => x.puuid === puuid);
    const valid = m.info.queueId === RANKED_SOLO_DUO && me &&
      !me.gameEndedInEarlySurrender; // las repeticiones (remake) no cuentan
    if (!valid) { found.ignoradas.push(id); continue; }
    const fecha = m.info.gameEndTimestamp || (m.info.gameStartTimestamp + m.info.gameDuration * 1000) || m.info.gameCreation;
    const empezada = m.info.gameStartTimestamp || m.info.gameCreation || fecha;
    // Campeón, posición y hechizos: para comprobar solos los castigos de las SERF SHELLS
    found.nuevas.push({
      id, win: Boolean(me.win), fecha, empezada, origen: "riot",
      campeonId: me.championId, campeon: me.championName, posicion: me.teamPosition || "", hechizos: [me.summoner1Id, me.summoner2Id]
    });
  }
}

async function doSync() {
  if (RANKING_PAUSADO) return { nuevas: 0, mensaje: "El ranking está en pausa: no se buscan partidas." };
  if (!RIOT_KEY) throw new Error("No hay clave de Riot");
  await adoptKey();
  const epoch = idsEpoch;
  const now = Date.now();
  const ini = Date.parse(DB.config.inicio), fin = Date.parse(DB.config.fin);
  if (now < ini) {
    const fallos = await relink(); // que las cuentas estén listas para cuando empiece
    if (epoch !== idsEpoch) return doSync();
    DB.sincronizado = new Date().toISOString();
    DB.ultimoError = fallos.length ? fallos.join(" · ") : null;
    save();
    return { nuevas: 0, mensaje: "El reto todavía no ha empezado: no hay partidas que buscar." };
  }
  const results = [];
  const errors = [];
  for (const j of DB.jugadores.map(x => JSON.parse(JSON.stringify(x)))) {
    try {
      const found = await scanPlayer(j, ini, Math.min(now, fin));
      results.push({ id: j.id, riotId: j.riotId, desde: j.desde, found });
      errors.push(...found.errores);
    }
    catch (e) { errors.push(j.riotId + ": " + e.message); }
  }

  if (epoch !== idsEpoch) return doSync(); // se cambió de aplicación de Riot a mitad: lo encontrado ya no vale

  // Mezcla en el estado actual (puede haber cambiado mientras se consultaba Riot)
  const before = positions();
  let nuevas = 0;
  for (const { id, riotId, desde, found } of results) {
    const j = DB.jugadores.find(x => x.id === id);
    if (!j || j.riotId !== riotId || j.desde !== desde) continue; // le han cambiado la cuenta mientras tanto: lo recoge la próxima búsqueda
    if (!j.puuid) j.puuid = found.puuid;
    for (const { hasta, puuid, cerrada } of found.anteriores) {
      const a = (j.cuentasAnteriores || []).find(x => x.hasta === hasta);
      if (a) Object.assign(a, { puuid, cerrada });
    }
    const have = new Set(j.partidas.map(m => m.id).concat(j.ignoradas));
    const added = found.nuevas.filter(m => !have.has(m.id));
    for (const m of added) { j.partidas.push(m); nuevas++; }
    for (const mid of found.ignoradas) if (!have.has(mid)) j.ignoradas.push(mid);
    useAegis(j, added);
    serf.checkGames(j.id, added);
  }
  if (nuevas) DB.jugadores.forEach(j => { j.posAnterior = before[j.id] || null; });
  DB.sincronizado = new Date().toISOString();
  DB.ultimoError = errors.length ? errors.join(" · ") : null;
  save();
  return { nuevas, errores: errors };
}

// Castigo AEGIS: la primera partida empezada después de que le tocara se marca (da el doble o no quita)
// y el castigo se desactiva solo
function useAegis(j, added) {
  const games = added.filter(m => m.origen === "riot").sort((a, b) => a.empezada - b.empezada);
  for (const a of serf.aegisOf(j.id)) { // del más antiguo al más nuevo: cada uno gasta una partida
    const m = games.find(x => !x.aegis && x.empezada >= a.fecha);
    if (!m) break;
    m.aegis = true;
    serf.finish(a.id);
  }
}

/* ---------------------------------------------------- perfiles públicos */

function findRegistered(riotId) {
  const key = riotId.toLowerCase();
  return DB.jugadores.find(j => j.riotId.toLowerCase() === key) ||
    // Los enlaces con una cuenta anterior llevan al mismo jugador
    DB.jugadores.find(j => (j.cuentasAnteriores || []).some(a => a.riotId.toLowerCase() === key)) || null;
}

// Riot ID en minúsculas -> nombre en el torneo. También con las cuentas anteriores, que salen en sus partidas viejas
function registeredNames() {
  const anteriores = DB.jugadores.flatMap(j => (j.cuentasAnteriores || []).map(a => [a.riotId.toLowerCase(), displayName(j)]));
  return new Map(anteriores.concat(DB.jugadores.map(j => [j.riotId.toLowerCase(), displayName(j)])));
}

// Situación del jugador en el torneo y lo que dio cada partida suya
function tournamentInfo(j) {
  const cfg = DB.config.puntos;
  const sorted = j.partidas.slice().sort((a, b) => a.fecha - b.fecha);
  const hist = sorted.map(letter).join("");
  const sim = Rules.simulate(hist, cfg);
  const deltas = {};
  Rules.timeline(hist, cfg).forEach((t, i) => { deltas[sorted[i].id] = t; });
  const puesto = positions()[j.id];
  return {
    puesto: puesto || null, descalificado: Boolean(j.descalificado), total: ranked().length,
    tier: sim.tier, division: sim.division, pts: sim.pts, v: sim.v, d: sim.d, enRiesgo: sim.enRiesgo, ultimas: sim.ultimas,
    deltas, partidasTorneo: sorted.filter(m => m.origen === "riot").map(m => m.id).reverse()
  };
}

// puuids: la cuenta del jugador y, si ha tenido otras en el torneo, también las anteriores
function summarizeMatch(m, puuids, deltas, inscritos) {
  const info = m.info;
  const me = info.participants.find(x => puuids.includes(x.puuid));
  if (!me) return null;
  const teamKills = info.participants.filter(x => x.teamId === me.teamId).reduce((n, x) => n + x.kills, 0);
  const part = x => {
    const styles = (x.perks && x.perks.styles) || [];
    const nombre = x.riotIdGameName || x.summonerName || "";
    const tag = x.riotIdTagline || "";
    return {
      nombre, tag, yo: x === me,
      inscrito: Boolean(tag) && inscritos.has((nombre + "#" + tag).toLowerCase()),
      apodo: (tag && inscritos.get((nombre + "#" + tag).toLowerCase())) || null,
      campeonId: x.championId, campeon: x.championName, nivel: x.champLevel, posicion: x.teamPosition || "",
      k: x.kills, d: x.deaths, a: x.assists,
      cs: (x.totalMinionsKilled || 0) + (x.neutralMinionsKilled || 0),
      oro: x.goldEarned, dano: x.totalDamageDealtToChampions, vision: x.visionScore,
      items: [x.item0, x.item1, x.item2, x.item3, x.item4, x.item5, x.item6],
      hechizos: [x.summoner1Id, x.summoner2Id],
      runas: {
        principal: styles[0] ? styles[0].style : 0,
        clave: styles[0] && styles[0].selections[0] ? styles[0].selections[0].perk : 0,
        secundaria: styles[1] ? styles[1].style : 0,
        todas: styles.flatMap(st => st.selections.map(sel => sel.perk)),
        fragmentos: x.perks && x.perks.statPerks ? [x.perks.statPerks.offense, x.perks.statPerks.flex, x.perks.statPerks.defense] : []
      },
      equipo: x.teamId, win: x.win, multi: x.largestMultiKill || 0
    };
  };
  const t = deltas && deltas[m.metadata.matchId];
  return {
    id: m.metadata.matchId, cola: info.queueId, inicio: info.gameStartTimestamp || info.gameCreation,
    duracion: info.gameEndTimestamp ? info.gameDuration : Math.round(info.gameDuration / 1000),
    win: me.win, remake: Boolean(me.gameEndedInEarlySurrender),
    kp: teamKills ? (me.kills + me.assists) / teamKills : 0,
    jugador: part(me),
    participantes: info.participants.map(part),
    equipos: (info.teams || []).map(tm => ({
      id: tm.teamId, win: tm.win,
      kills: tm.objectives.champion.kills, torres: tm.objectives.tower.kills,
      dragones: tm.objectives.dragon.kills, barones: tm.objectives.baron.kills
    })),
    torneo: t ? { delta: t.delta, sube: t.sube, baja: t.baja, tier: t.tier, division: t.division, pts: t.pts, aegis: t.aegis, placement: t.placement } : null
  };
}

const PAGE = 10;
const FILTERS = { todas: "", "420": "&queue=420", "440": "&queue=440", torneo: null };

async function playerProfile(riotId, filtro, inicio) {
  const reg = findRegistered(riotId);
  await adoptKey();
  let puuid = reg && reg.puuid;
  if (!puuid) {
    const acc = await resolveAccount(riotId);
    if (!acc) throw Object.assign(new Error("No existe la cuenta " + riotId + ". Revisa el nombre y el tag."), { status: 404 });
    puuid = acc.puuid;
  }
  const safe = p => p.catch(e => { console.error("Perfil " + riotId + ": " + e.message); return null; });
  const pu = encodeURIComponent(puuid);
  const torneo = reg ? tournamentInfo(reg) : null;

  let ids;
  if (filtro === "torneo") ids = torneo ? torneo.partidasTorneo.slice(inicio, inicio + PAGE + 1) : [];
  else {
    ids = await cached("ids:" + puuid + ":" + filtro + ":" + inicio, 120e3, () =>
      riot("/lol/match/v5/matches/by-puuid/" + pu + "/ids?start=" + inicio + "&count=" + (PAGE + 1) + FILTERS[filtro]));
    ids = ids || [];
  }
  const hayMas = ids.length > PAGE;
  ids = ids.slice(0, PAGE);

  const [cuenta, invocador, ligas, partidas] = await Promise.all([
    safe(cached("accp:" + puuid, 3600e3, () => riot("/riot/account/v1/accounts/by-puuid/" + pu))),
    safe(cached("summ:" + puuid, 600e3, () => riot("/lol/summoner/v4/summoners/by-puuid/" + pu, "plataforma"))),
    safe(cached("league:" + puuid, 300e3, () => riot("/lol/league/v4/entries/by-puuid/" + pu, "plataforma"))),
    Promise.all(ids.map(id => safe(getMatch(id))))
  ]);

  const rango = q => {
    const e = (ligas || []).find(x => x.queueType === q);
    return e ? { tier: e.tier, rank: e.rank, lp: e.leaguePoints, v: e.wins, d: e.losses } : null;
  };
  const inscritos = registeredNames();
  const puuids = [puuid].concat(((reg && reg.cuentasAnteriores) || []).map(a => a.puuid).filter(Boolean));
  const name = cuenta ? { nombre: cuenta.gameName, tag: cuenta.tagLine } : splitRiotId(reg ? reg.riotId : riotId);
  return {
    apodo: reg ? displayName(reg) : null,
    cuenta: { nombre: name.nombre || name.gameName, tag: name.tag || name.tagLine, nivel: invocador ? invocador.summonerLevel : null, icono: invocador ? invocador.profileIconId : null },
    rangos: { solo: rango("RANKED_SOLO_5x5"), flex: rango("RANKED_FLEX_SR") },
    torneo: torneo && Object.assign({}, torneo, { deltas: undefined, partidasTorneo: undefined }),
    filtro, inicio, hayMas,
    partidas: partidas.filter(Boolean).map(m => summarizeMatch(m, puuids, torneo && torneo.deltas, inscritos)).filter(Boolean)
  };
}

// Detrás del proxy de Railway todas las visitas llegan desde la misma IP; la real viene en X-Real-IP.
// Fuera de Railway no se hace caso de esa cabecera, porque cualquiera podría inventársela.
function clientIp(req) {
  return (EN_RAILWAY && String(req.headers["x-real-ip"] || "").trim()) || req.socket.remoteAddress;
}

// Los contadores por IP se vacían solos para no crecer sin límite
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of lookups) if (!list.some(t => t > now - 60e3)) lookups.delete(ip);
  for (const [ip, f] of failedLogins) if (f.until < now) failedLogins.delete(ip);
  for (const [token, exp] of sessions) if (exp < now) sessions.delete(token);
}, 10 * 60e3).unref();

const lookups = new Map(); // ip -> marcas de tiempo, para que nadie agote el límite de Riot
function allowLookup(ip) {
  const now = Date.now();
  const list = (lookups.get(ip) || []).filter(t => t > now - 60e3);
  if (list.length >= 30) return false;
  list.push(now);
  lookups.set(ip, list);
  return true;
}

/* ------------------------------------------------------- clave de Riot */

const KEY_FORMAT = /^RGAPI-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Prueba una clave sin tocar la actual: 404 en una cuenta inventada = Riot la acepta
async function checkKey(key) {
  await acquire();
  const res = await fetch(RIOT_BASE + "/riot/account/v1/accounts/by-riot-id/ddq-check/0000", {
    headers: { "X-Riot-Token": key }, signal: AbortSignal.timeout(15000)
  }).catch(e => { throw new Error("No se pudo contactar con Riot (" + e.message + ")"); });
  if (res.status === 401 || res.status === 403) return false;
  if (res.status === 404 || res.ok || res.status === 429) return true;
  throw new Error("Riot respondió " + res.status + " al probar la clave");
}

// Guarda la clave para que sobreviva a un reinicio: en Railway, en el volumen; si no, en la línea RIOT_API_KEY de .env
function writeEnvKey(key) {
  if (EN_RAILWAY) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
    return;
  }
  let text = "";
  try { text = fs.readFileSync(ENV_FILE, "utf8"); } catch {}
  text = /^RIOT_API_KEY=.*$/m.test(text)
    ? text.replace(/^RIOT_API_KEY=.*$/m, "RIOT_API_KEY=" + key)
    : (text ? text.replace(/\n?$/, "\n") : "") + "RIOT_API_KEY=" + key + "\n";
  fs.writeFileSync(ENV_FILE, text, { mode: 0o600 });
}

function keyInfo() {
  const meta = DB.clave || {};
  const known = RIOT_KEY && meta.final === RIOT_KEY.slice(-5);
  return {
    mascara: RIOT_KEY ? "RGAPI-…" + RIOT_KEY.slice(-5) : null,
    estado: RIOT_KEY ? keyState : "sin-clave",
    personal: Boolean(known && meta.personal),
    guardada: known ? meta.guardada : null,
    caduca: known && !meta.personal ? meta.caduca : null
  };
}

/* ------------------------------------------------------------- sesiones */

const sessions = new Map(); // token -> caducidad
const failedLogins = new Map(); // ip -> { n, until }

function newSession() {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, Date.now() + SESSION_HOURS * 3600e3);
  return token;
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); // el token es hexadecimal
  }
  return out;
}

function isAdmin(req) {
  const t = cookies(req).ddq_admin;
  const exp = t && sessions.get(t);
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(t); return false; }
  return true;
}

function samePassword(given) {
  const a = crypto.createHash("sha256").update(String(given)).digest();
  const b = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

/* ------------------------------------------------------------- HTTP */

const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".woff2": "font/woff2", ".json": "application/json", ".txt": "text/plain; charset=utf-8"
};
const PUBLIC_DIRS = ["css", "js", "img", "app"]; // app/: la app de iPhone (PWA), del proyecto downqchallenge-pwa
const PUBLIC_FILES = ["index.html", "admin.html", "jugadores.html", "serf-shells.html", "obs.html", "privacidad.html",
  "widgets.html", "obs-ranking.html", "obs-rango.html", "obs-musica.html", "borrut.html"];

function send(res, status, body, headers) {
  res.writeHead(status, Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, headers));
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname).replace(/^\/+/, "") || "index.html"; }
  catch { return send(res, 400, { error: "Dirección no válida" }); }
  if (PUBLIC_FILES.includes(rel + ".html")) rel += ".html";
  // La app de iPhone vive en /app/: sin la barra final, sus rutas relativas no funcionarían
  if (rel === "app") { res.writeHead(301, { Location: "/app/" }); return res.end(); }
  if (rel === "app/") rel = "app/index.html";
  // La ruta se comprueba YA decodificada: nada de «..», barras invertidas ni archivos ocultos
  const segments = rel.split("/");
  const safe = !/[\\\0]/.test(rel) && segments.every(x => x && !x.startsWith("."));
  const allowed = PUBLIC_FILES.includes(rel) || (segments.length > 1 && PUBLIC_DIRS.includes(segments[0]));
  if (!safe || !allowed) return send(res, 404, { error: "No encontrado" });
  const file = path.join(WEB, ...segments);
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: "No encontrado" });
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN", "Referrer-Policy": "same-origin"
    });
    res.end(buf);
  });
}

function readBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > maxBytes) { reject(Object.assign(new Error("Petición demasiado grande"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(Object.assign(new Error("JSON no válido"), { status: 400 })); }
    });
    req.on("error", reject);
  });
}

const RIOT_ID = /^[^#]{3,16}#[A-Za-z0-9]{2,5}$/;

function badRequest(msg) { return Object.assign(new Error(msg), { status: 400 }); }

function cleanRiotId(v) {
  const s = String(v || "").trim().replace(/\s*#\s*/, "#");
  if (!RIOT_ID.test(s)) throw badRequest("«" + (v || "") + "» no es un Riot ID válido. Formato: Nombre#TAG");
  return s;
}

const NAME_MAX = 24;

// Nombre opcional que pone el admin. Vacío = se usa el del Riot ID
function cleanName(v) {
  const s = String(v || "").replace(/\s+/g, " ").trim();
  if (s.length > NAME_MAX) throw badRequest("El nombre puede tener como mucho " + NAME_MAX + " caracteres");
  if (/[<>#]/.test(s)) throw badRequest("El nombre no puede llevar los caracteres < > #");
  return s;
}

// Valida el Riot ID e intenta vincular la cuenta con Riot si hay clave
async function readPlayerInput(body, existing) {
  const riotId = cleanRiotId(body.riotId);
  const other = DB.jugadores.find(j => j !== existing && j.riotId.toLowerCase() === riotId.toLowerCase());
  if (other) throw badRequest(other.riotId + " ya está inscrito");
  const nombre = cleanName(body.nombre);
  const key = (nombre || splitRiotId(riotId).gameName).toLowerCase();
  const twin = DB.jugadores.find(j => j !== existing && displayName(j).toLowerCase() === key);
  if (twin) throw badRequest("Ya hay un jugador que sale como «" + displayName(twin) + "» (" + twin.riotId + "). Ponle otro nombre.");
  const canal = twitch.clean(body.twitch);
  if (canal === null) throw badRequest("«" + body.twitch + "» no es un canal de Twitch válido. Pon el nombre del canal o su enlace (twitch.tv/nombre)");

  const avisos = [];
  const same = existing && existing.riotId.toLowerCase() === riotId.toLowerCase();
  let puuid = same ? existing.puuid : null;
  const epoch = idsEpoch;
  if (!puuid && RIOT_KEY) {
    try { puuid = await resolvePuuid(riotId); }
    catch (e) {
      if (/No existe/.test(e.message)) throw badRequest(e.message + " (revisa nombre y tag)");
      avisos.push(e.message);
    }
  }
  if (epoch !== idsEpoch) puuid = null; // se vincula en la próxima búsqueda
  if (!RIOT_KEY) avisos.push("Sin clave de Riot: la cuenta se vinculará cuando configures RIOT_API_KEY.");
  return { riotId, nombre, twitch: canal, puuid: puuid || null, avisos };
}

/* ------------------------------------------------------------ DownQ Client */

// El instalador de Windows se publica en las releases de GitHub de su proyecto. Se mira cuál es la última
// (cada 10 min como mucho) para que el botón de descarga lleve siempre a la versión nueva.
const CLIENT_REPO = "izzancaanoo/DOWNQCLIENT";
const CLIENT_RELEASES = "https://github.com/" + CLIENT_REPO + "/releases/latest";
let clientCache = { at: 0, data: null, pending: null };

function latestClient() {
  if (clientCache.data && Date.now() - clientCache.at < 10 * 60e3) return Promise.resolve(clientCache.data);
  if (!clientCache.pending) {
    clientCache.pending = (async () => {
      const r = await fetch("https://api.github.com/repos/" + CLIENT_REPO + "/releases/latest", {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "downqchallenge-web" },
        signal: AbortSignal.timeout(8000)
      });
      if (!r.ok) throw new Error("GitHub respondió " + r.status);
      const rel = await r.json();
      const exe = (rel.assets || []).find(a => /setup\.exe$/i.test(a.name));
      if (!exe) throw new Error("La última versión no tiene instalador");
      clientCache = { at: Date.now(), pending: null, data: {
        version: String(rel.tag_name || "").replace(/^v/, ""), fecha: rel.published_at,
        tamano: exe.size, archivo: exe.name, url: exe.browser_download_url
      } };
      return clientCache.data;
    })().catch(e => {
      clientCache.pending = null;
      console.error("DownQ Client: " + e.message);
      if (clientCache.data) return clientCache.data; // mejor una versión de hace un rato que nada
      throw e;
    });
  }
  return clientCache.pending;
}

function findPlayer(id) {
  const j = DB.jugadores.find(x => x.id === id);
  if (!j) throw Object.assign(new Error("Ese jugador ya no existe"), { status: 404 });
  return j;
}

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (pathname === "/api/torneo" && method === "GET") return send(res, 200, publicView());
  if (pathname.startsWith("/api/serf/")) return serf.handlePublic(req, res, pathname);
  if (pathname.startsWith("/api/musica/")) return musica.handlePublic(req, res, pathname);

  // El bot DownQClipper pregunta de quién es la clave con la que el DownQ Client le avisa de una jugada
  // (la clave personal de SERF SHELLS, que el cliente ya tiene). Solo responde con el nombre y el canal
  if (pathname === "/api/clipper/jugador" && method === "GET") {
    const clave = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
    const j = clave.length >= 32 ? DB.jugadores.find(x => x.claveJugador === clave) : null;
    if (!j) return send(res, 401, { error: "Clave no válida" });
    return send(res, 200, { nombre: displayName(j), twitch: j.twitch || null });
  }
  if (pathname === "/api/clips" && method === "GET") return send(res, 200, { clips: clipper.publicClips() }, { "Cache-Control": "public, max-age=15" });
  if (pathname === "/api/webhooks/downqclipper" && method === "POST") {
    const [status, body] = await clipper.handleWebhook(req);
    return send(res, status, body);
  }

  // Mejores momentos que se ven en la portada: solo los días publicados (ver recopilatorio.js)
  if (pathname === "/api/recopilatorios" && method === "GET") return send(res, 200, { dias: recopilatorio.publicos() });
  if (pathname.startsWith("/api/recopilatorios/ver/") && (method === "GET" || method === "HEAD")) return recopilatorio.ver(req, res, pathname.split("/")[4]);

  if (pathname === "/api/recopilatorios/subir" && method === "POST") return recopilatorio.subir(req, res);

  if (pathname === "/api/cliente" && method === "GET") {
    try { return send(res, 200, await latestClient()); }
    catch { return send(res, 502, { error: "No se pudo consultar la última versión", releases: CLIENT_RELEASES }); }
  }
  // Lleva directo al instalador de la última versión (o, si GitHub falla, a la página de descargas)
  if (pathname === "/api/cliente/descargar" && method === "GET") {
    const url = await latestClient().then(c => c.url, () => CLIENT_RELEASES);
    res.writeHead(302, { Location: url, "Cache-Control": "no-store" });
    return res.end();
  }

  if (pathname === "/api/jugadores" && method === "GET") {
    const pos = positions();
    const cfg = DB.config.puntos;
    const list = DB.jugadores.map(j => {
      const sim = Rules.simulate(history(j), cfg);
      return { riotId: j.riotId, nombre: displayName(j), puesto: pos[j.id] || null, descalificado: Boolean(j.descalificado), tier: sim.tier, division: sim.division, pts: sim.pts };
    });
    list.sort((a, b) => (a.puesto || Infinity) - (b.puesto || Infinity) || a.nombre.localeCompare(b.nombre, "es"));
    return send(res, 200, { jugadores: list });
  }

  if (pathname === "/api/jugador" && method === "GET") {
    const q = new URL(req.url, "http://localhost").searchParams;
    const riotId = cleanRiotId(q.get("id"));
    const filtro = Object.prototype.hasOwnProperty.call(FILTERS, q.get("filtro")) ? q.get("filtro") : "todas";
    const inicio = Math.min(Math.max(0, parseInt(q.get("inicio"), 10) || 0), 90);
    if (!RIOT_KEY) return send(res, 503, { error: "El servidor no tiene clave de Riot configurada." });
    if (!allowLookup(clientIp(req))) return send(res, 429, { error: "Demasiadas búsquedas seguidas. Espera un minuto." });
    try { return send(res, 200, await playerProfile(riotId, filtro, inicio)); }
    catch (e) { if (!e.status) e.status = 502; throw e; } // errores de Riot: se enseña el motivo
  }

  if (pathname === "/api/admin/login" && method === "POST") {
    const ip = clientIp(req);
    const f = failedLogins.get(ip);
    if (f && f.n >= 5 && f.until > Date.now()) return send(res, 429, { error: "Demasiados intentos. Espera unos minutos." });
    if (!ADMIN_PASSWORD) return send(res, 503, { error: "Falta ADMIN_PASSWORD en .env" });
    const body = await readBody(req);
    if (!samePassword(body.password || "")) {
      const n = f && f.until > Date.now() ? f.n + 1 : 1;
      failedLogins.set(ip, { n, until: Date.now() + 10 * 60e3 });
      return send(res, 401, { error: "Contraseña incorrecta" });
    }
    failedLogins.delete(ip);
    const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
    return send(res, 200, { ok: true }, {
      "Set-Cookie": "ddq_admin=" + newSession() + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=" + SESSION_HOURS * 3600 + secure
    });
  }

  if (!pathname.startsWith("/api/admin/")) return send(res, 404, { error: "No encontrado" });
  if (!isAdmin(req)) return send(res, 401, { error: "Inicia sesión" });
  if (method !== "GET" && !/^application\/json/.test(req.headers["content-type"] || "")) {
    return send(res, 415, { error: "Se esperaba JSON" });
  }

  const parts = pathname.split("/").slice(3); // tras /api/admin/

  if (parts[0] === "logout" && method === "POST") {
    sessions.delete(cookies(req).ddq_admin);
    return send(res, 200, { ok: true }, { "Set-Cookie": "ddq_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
  }

  if (parts[0] === "estado" && method === "GET") return send(res, 200, adminView());
  if (parts[0] === "serf") return serf.handleAdmin(req, res, parts.slice(1));

  if (parts[0] === "clave" && method === "PUT") {
    const body = await readBody(req);
    const key = String(body.clave || "").trim();
    if (!KEY_FORMAT.test(key)) throw badRequest("Eso no parece una clave de Riot. Tiene que ser como RGAPI-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx");
    let ok;
    try { ok = await checkKey(key); }
    catch (e) { throw Object.assign(e, { status: 502 }); }
    if (!ok) throw badRequest("Riot rechaza esta clave. Si la acabas de regenerar, espera un par de minutos y vuelve a probar.");
    RIOT_KEY = key;
    keyState = "ok";
    writeEnvKey(key);
    const now = Date.now();
    DB.clave = {
      final: key.slice(-5), personal: Boolean(body.personal),
      guardada: new Date(now).toISOString(),
      caduca: body.personal ? null : new Date(now + DEV_KEY_HOURS * 3600e3).toISOString()
    };
    DB.ultimoError = null;
    save();
    // Si falla, se reintenta en cada búsqueda. La búsqueda vuelve a vincular las cuentas sin hacer esperar al panel
    await adoptKey().catch(e => console.error("Cuentas vinculadas: " + e.message));
    sync().catch(e => console.error("Sincronización fallida: " + e.message));
    startSyncLoop();
    return send(res, 200, { estado: adminView() });
  }

  if (parts[0] === "twitch" && method === "PUT") {
    const body = await readBody(req);
    await twitch.setCreds(body.clientId, body.clientSecret);
    return send(res, 200, { estado: adminView() });
  }

  if (parts[0] === "clipper" && method === "POST") {
    await clipper.refresh();
    return send(res, 200, { estado: adminView() });
  }

  if (parts[0] === "recopilatorios" && parts.length === 2 && method === "GET") return recopilatorio.descargar(req, res, parts[1]);

  if (parts[0] === "sync" && method === "POST") {
    try {
      const r = await sync();
      return send(res, 200, Object.assign({ estado: adminView() }, r));
    } catch (e) {
      DB.ultimoError = e.message; save();
      return send(res, 502, { error: e.message, estado: adminView() });
    }
  }

  if (parts[0] === "config" && method === "PUT") {
    const body = await readBody(req);
    const ini = Date.parse(body.inicio), fin = Date.parse(body.fin);
    if (isNaN(ini) || isNaN(fin)) throw badRequest("Fechas no válidas");
    if (fin <= ini) throw badRequest("La fecha de fin tiene que ser posterior a la de inicio");
    DB.config.inicio = new Date(ini).toISOString();
    DB.config.fin = new Date(fin).toISOString();
    // Quita las partidas de Riot que quedan fuera del nuevo plazo (las manuales se respetan).
    // No se marcan como ignoradas: si se amplía el plazo, la próxima búsqueda las recupera.
    let quitadas = 0;
    for (const j of DB.jugadores) {
      const antes = j.partidas.length;
      j.partidas = j.partidas.filter(m => {
        if (m.origen !== "riot") return true;
        const t = m.empezada || m.fecha;
        return t >= ini && t <= fin;
      });
      quitadas += antes - j.partidas.length;
      for (const a of j.cuentasAnteriores || []) a.cerrada = false; // que también se busquen en ellas las del nuevo plazo
    }
    save();
    return send(res, 200, { quitadas, estado: adminView() });
  }

  if (parts[0] === "jugadores") {
    if (parts.length === 1 && method === "POST") {
      const input = await readPlayerInput(await readBody(req), null);
      DB.jugadores.push({ id: crypto.randomUUID(), riotId: input.riotId, nombre: input.nombre, twitch: input.twitch, puuid: input.puuid, partidas: [], ignoradas: [], posAnterior: null });
      serf.sync(); // le crea sus enlaces de SERF SHELLS
      save();
      if (input.twitch) await twitch.refresh();
      return send(res, 201, { avisos: input.avisos, estado: adminView() });
    }
    const id = parts[1];
    if (parts.length === 2 && method === "PUT") {
      const input = await readPlayerInput(await readBody(req), findPlayer(id));
      const j = findPlayer(id); // puede haberse borrado mientras se consultaba Riot
      if (j.riotId.toLowerCase() !== input.riotId.toLowerCase()) {
        // Si es la misma cuenta con otro nombre (mismo PUUID) no hay nada que cambiar. Si es otra, el jugador sigue
        // donde estaba: conserva todo y la nueva cuenta desde ahora. Sin partidas de Riot no hay nada que continuar
        // (será una errata al inscribirlo): la nueva cuenta desde el principio
        const mismaCuenta = j.puuid && j.puuid === input.puuid;
        const conservadas = j.partidas.filter(m => m.origen === "riot").length;
        if (!mismaCuenta && conservadas) {
          const ahora = Date.now();
          j.cuentasAnteriores = (j.cuentasAnteriores || []).concat({ riotId: j.riotId, puuid: j.puuid || null, desde: j.desde || null, hasta: ahora, cerrada: false });
          j.desde = ahora;
          input.avisos.push("Cuenta cambiada: conserva sus partidas y sus PRZPOINTS, y desde ahora cuentan las que empiece con " + input.riotId + ".");
        }
      }
      j.riotId = input.riotId;
      j.nombre = input.nombre;
      const canalNuevo = (j.twitch || "") !== input.twitch;
      j.twitch = input.twitch;
      j.puuid = input.puuid;
      save();
      if (canalNuevo && input.twitch) await twitch.refresh();
      return send(res, 200, { avisos: input.avisos, estado: adminView() });
    }
    if (parts.length === 2 && method === "DELETE") {
      findPlayer(id);
      DB.jugadores = DB.jugadores.filter(x => x.id !== id);
      serf.sync();
      save();
      return send(res, 200, { estado: adminView() });
    }
    if (parts[2] === "descalificado" && parts.length === 3 && method === "PUT") {
      const j = findPlayer(id);
      const body = await readBody(req);
      if (typeof body.descalificado !== "boolean") throw badRequest("Indica si está descalificado");
      if (Boolean(j.descalificado) !== body.descalificado) { setDescalificado(j, body.descalificado); save(); }
      return send(res, 200, { estado: adminView() });
    }
    if (parts[2] === "partidas" && parts.length === 3 && method === "POST") {
      const j = findPlayer(id);
      const body = await readBody(req);
      if (typeof body.win !== "boolean") throw badRequest("Indica si fue victoria o derrota");
      j.partidas.push({ id: "manual-" + crypto.randomUUID(), win: body.win, fecha: Date.now(), origen: "manual" });
      save();
      return send(res, 201, { estado: adminView() });
    }
    if (parts[2] === "partidas" && parts.length === 4 && method === "DELETE") {
      const j = findPlayer(id);
      const mid = decodeURIComponent(parts[3]);
      const m = j.partidas.find(x => x.id === mid);
      if (!m) throw Object.assign(new Error("Esa partida ya no existe"), { status: 404 });
      j.partidas = j.partidas.filter(x => x.id !== mid);
      if (m.origen === "riot") j.ignoradas.push(mid); // que no vuelva en la próxima sincronización
      save();
      return send(res, 200, { estado: adminView() });
    }
  }

  return send(res, 404, { error: "No encontrado" });
}

function parsePath(url) {
  try { return new URL("http://localhost" + (url.startsWith("/") ? url : "/")).pathname; }
  catch { throw badRequest("Dirección no válida"); }
}

const server = http.createServer(async (req, res) => {
  try {
    const pathname = parsePath(req.url);
    if (pathname.startsWith("/api/")) await handleApi(req, res, pathname);
    else if (req.method === "GET" || req.method === "HEAD") serveStatic(req, res, pathname);
    else send(res, 405, { error: "Método no permitido" });
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? "Error interno del servidor" : e.message });
  }
});

// Búsqueda automática: arranca al iniciar si hay clave, o en cuanto se pegue una en el panel
let syncTimer = null;
function startSyncLoop() {
  if (syncTimer || !RIOT_KEY) return;
  const run = () => sync().then(
    r => { if (r.nuevas) console.log(new Date().toLocaleString("es-ES") + " · " + r.nuevas + " partidas nuevas"); },
    e => console.error("Sincronización fallida: " + e.message)
  );
  setTimeout(run, 3000);
  syncTimer = setInterval(run, SYNC_MINUTES * 60e3);
}

// Por defecto Node corta a los 5 min, y el recopilatorio puede tardar más en subir
server.requestTimeout = 15 * 60e3;

server.on("error", e => {
  if (e.code === "EADDRINUSE") {
    console.error("\nEl puerto " + PORT + " ya está ocupado: hay otro servidor del torneo abierto.\n" +
      "Ciérralo (Ctrl+C en su terminal, o el botón ■ rojo de VS Code) y vuelve a arrancar.\n");
  } else console.error(e);
  process.exit(1);
});

// Railway avisa así antes de cada actualización. Los datos se guardan en cada cambio: se puede cerrar ya
process.on("SIGTERM", () => process.exit(0));

server.listen(PORT, HOST, () => {
  twitch.start();
  clipper.start();
  if (SIN_VOLUMEN) console.warn("AVISO: este servicio de Railway no tiene volumen. Los datos se BORRARÁN en la próxima actualización.");
  console.log("DownQChallenge en http://" + (HOST === "0.0.0.0" ? "localhost" : HOST) + ":" + PORT);
  console.log("Panel de admin:   http://" + (HOST === "0.0.0.0" ? "localhost" : HOST) + ":" + PORT + "/admin.html");
  if (!ADMIN_PASSWORD) console.warn("AVISO: falta ADMIN_PASSWORD en .env, el panel de admin no dejará entrar.");
  if (!RIOT_KEY) console.warn("AVISO: no hay clave de Riot. Pégala en el panel de admin o en RIOT_API_KEY de .env.");
  else {
    checkKey(RIOT_KEY).then(
      ok => { keyState = ok ? "ok" : "rechazada"; console.log(ok ? "Clave de Riot aceptada." : "Clave de Riot: Riot la rechaza (caducada o mal copiada)."); },
      e => console.error("Clave de Riot: " + e.message)
    );
    startSyncLoop();
  }
});
