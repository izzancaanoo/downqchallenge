/*
 * Servidor del DuoDownQChallenge. Sin dependencias: solo Node.js 22 o superior.
 *
 *   node server.js
 *
 * - Sirve la web, que está en public/ (es lo único que se reparte).
 * - Guarda torneo y parejas en data/torneo.json.
 * - Panel de admin protegido con la contraseña de .env (ADMIN_PASSWORD).
 * - Cada SYNC_MINUTES consulta la API de Riot y añade las partidas clasificatorias
 *   Solo/Duo que los dos miembros de cada pareja han jugado juntos en el mismo equipo.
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
// false: el buscador de jugadores solo encuentra a los inscritos en el torneo
const BUSCAR_CUALQUIERA = /^(1|true|si|sí)$/i.test(process.env.BUSCAR_CUALQUIERA || "");
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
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
    parejas: [],
    sincronizado: null,
    ultimoError: null
  };
}

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    d.config = Object.assign(defaultData().config, d.config);
    d.parejas = Array.isArray(d.parejas) ? d.parejas : [];
    d.parejas.forEach(p => {
      p.partidas = Array.isArray(p.partidas) ? p.partidas : [];
      p.ignoradas = Array.isArray(p.ignoradas) ? p.ignoradas : [];
    });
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
  audioDir: path.join(DATA_DIR, "audios")
});

function history(p) {
  return p.partidas.slice().sort((a, b) => a.fecha - b.fecha).map(m => (m.win ? "V" : "D")).join("");
}

function ranked() {
  const cfg = DB.config.puntos;
  return DB.parejas
    .map(p => Object.assign({ pareja: p }, Rules.simulate(history(p), cfg)))
    .sort(Rules.compare(cfg));
}

function positions() {
  const out = {};
  ranked().forEach((t, i) => { out[t.pareja.id] = i + 1; });
  return out;
}

function splitRiotId(riotId) {
  const i = riotId.lastIndexOf("#");
  return { gameName: riotId.slice(0, i), tagLine: riotId.slice(i + 1) };
}

// Lo que ve cualquiera: mismo formato que js/data.js
function publicView() {
  const pos = positions();
  return {
    config: DB.config,
    sincronizado: DB.sincronizado,
    cadaMinutos: SYNC_MINUTES,
    parejas: DB.parejas.map(p => ({
      nombre: p.nombre,
      jugadores: p.jugadores.map(j => {
        const r = splitRiotId(j.riotId);
        return { nombre: r.gameName, tag: "#" + r.tagLine };
      }),
      partidas: history(p),
      cambio: p.posAnterior ? p.posAnterior - pos[p.id] : 0
    }))
  };
}

function adminView() {
  const cfg = DB.config.puntos;
  return {
    sinVolumen: SIN_VOLUMEN,
    riotConfigurado: Boolean(RIOT_KEY),
    clave: keyInfo(),
    riotClave: keyState,
    region: RIOT_REGION,
    cadaMinutos: SYNC_MINUTES,
    sincronizando: Boolean(syncing),
    sincronizado: DB.sincronizado,
    ultimoError: DB.ultimoError,
    config: DB.config,
    parejas: ranked().map((t, i) => {
      const p = t.pareja;
      return {
        id: p.id,
        puesto: i + 1,
        nombre: p.nombre,
        jugadores: p.jugadores.map(j => ({ riotId: j.riotId, vinculado: Boolean(j.puuid) })),
        rango: t.division ? t.tier + " " + t.division : t.tier,
        tier: t.tier,
        pts: t.pts, v: t.v, d: t.d, enRiesgo: t.enRiesgo,
        partidas: p.partidas.slice().sort((a, b) => b.fecha - a.fecha)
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
    const linked = DB.parejas.flatMap(p => p.jugadores).find(j => j.puuid);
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
      DB.parejas.forEach(p => p.jugadores.forEach(j => { j.puuid = null; }));
      if (linked) console.log("La clave es de otra aplicación de Riot: se vuelven a vincular las cuentas.");
    }
    DB.huellaClave = keyPrint(key);
    save();
  }
}

// Vincula las cuentas que falten. Devuelve los errores, sin parar por uno
async function relink() {
  const errors = [];
  for (const { id, riotId } of DB.parejas.flatMap(p => p.jugadores).filter(j => !j.puuid).map(j => ({ id: j.id, riotId: j.riotId }))) {
    const epoch = idsEpoch;
    try {
      const puuid = await resolvePuuid(riotId);
      const j = DB.parejas.flatMap(p => p.jugadores).find(x => x.id === id && x.riotId === riotId);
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

// Consulta Riot sin tocar DB; devuelve lo encontrado para mezclarlo al final
async function scanPair(snapshot, startSec, endSec) {
  const found = { puuids: [], nuevas: [], ignoradas: [] };
  const puuids = [];
  for (const j of snapshot.jugadores) {
    const puuid = j.puuid || await resolvePuuid(j.riotId);
    puuids.push(puuid);
    found.puuids.push({ riotId: j.riotId, puuid });
  }
  const [a, b] = puuids;
  const idsB = new Set(await matchIds(b, startSec, endSec));
  const known = new Set(snapshot.partidas.map(m => m.id).concat(snapshot.ignoradas || []));
  const candidates = (await matchIds(a, startSec, endSec)).filter(id => idsB.has(id) && !known.has(id));

  for (const id of candidates) {
    const m = await getMatch(id);
    if (!m || !m.info) continue;
    const pa = m.info.participants.find(x => x.puuid === a);
    const pb = m.info.participants.find(x => x.puuid === b);
    const valid = m.info.queueId === RANKED_SOLO_DUO && pa && pb && pa.teamId === pb.teamId &&
      !pa.gameEndedInEarlySurrender; // las repeticiones (remake) no cuentan
    if (!valid) { found.ignoradas.push(id); continue; }
    const fecha = m.info.gameEndTimestamp || (m.info.gameStartTimestamp + m.info.gameDuration * 1000) || m.info.gameCreation;
    const empezada = m.info.gameStartTimestamp || m.info.gameCreation || fecha;
    found.nuevas.push({ id, win: Boolean(pa.win), fecha, empezada, origen: "riot" });
  }
  return found;
}

async function doSync() {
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
  const startSec = Math.floor(ini / 1000), endSec = Math.floor(Math.min(now, fin) / 1000);

  const results = [];
  const errors = [];
  for (const p of DB.parejas.map(x => JSON.parse(JSON.stringify(x)))) {
    try { results.push({ id: p.id, found: await scanPair(p, startSec, endSec) }); }
    catch (e) { errors.push(p.nombre + ": " + e.message); }
  }

  if (epoch !== idsEpoch) return doSync(); // se cambió de aplicación de Riot a mitad: lo encontrado ya no vale

  // Mezcla en el estado actual (puede haber cambiado mientras se consultaba Riot)
  const before = positions();
  let nuevas = 0;
  for (const { id, found } of results) {
    const p = DB.parejas.find(x => x.id === id);
    if (!p) continue;
    for (const { riotId, puuid } of found.puuids) {
      const j = p.jugadores.find(x => x.riotId === riotId);
      if (j && !j.puuid) j.puuid = puuid;
    }
    const have = new Set(p.partidas.map(m => m.id).concat(p.ignoradas));
    for (const m of found.nuevas) if (!have.has(m.id)) { p.partidas.push(m); nuevas++; }
    for (const mid of found.ignoradas) if (!have.has(mid)) p.ignoradas.push(mid);
  }
  if (nuevas) DB.parejas.forEach(p => { p.posAnterior = before[p.id]; });
  DB.sincronizado = new Date().toISOString();
  DB.ultimoError = errors.length ? errors.join(" · ") : null;
  save();
  return { nuevas, errores: errors };
}

/* ---------------------------------------------------- perfiles públicos */

function findRegistered(riotId) {
  const key = riotId.toLowerCase();
  for (const p of DB.parejas) {
    const j = p.jugadores.find(x => x.riotId.toLowerCase() === key);
    if (j) return { pareja: p, jugador: j };
  }
  return null;
}

function registeredNames() {
  const out = new Set();
  DB.parejas.forEach(p => p.jugadores.forEach(j => out.add(j.riotId.toLowerCase())));
  return out;
}

// Situación de la pareja en el torneo y lo que dio cada partida suya
function tournamentInfo(p, riotId) {
  const cfg = DB.config.puntos;
  const sorted = p.partidas.slice().sort((a, b) => a.fecha - b.fecha);
  const hist = sorted.map(m => (m.win ? "V" : "D")).join("");
  const sim = Rules.simulate(hist, cfg);
  const deltas = {};
  Rules.timeline(hist, cfg).forEach((t, i) => { deltas[sorted[i].id] = t; });
  const puesto = positions()[p.id];
  const companero = p.jugadores.find(j => j.riotId.toLowerCase() !== riotId.toLowerCase());
  return {
    pareja: p.nombre, companero: companero ? companero.riotId : null, puesto, total: DB.parejas.length,
    tier: sim.tier, division: sim.division, pts: sim.pts, v: sim.v, d: sim.d, enRiesgo: sim.enRiesgo, ultimas: sim.ultimas,
    deltas, partidasTorneo: sorted.filter(m => m.origen === "riot").map(m => m.id).reverse()
  };
}

function summarizeMatch(m, puuid, deltas, inscritos) {
  const info = m.info;
  const me = info.participants.find(x => x.puuid === puuid);
  if (!me) return null;
  const teamKills = info.participants.filter(x => x.teamId === me.teamId).reduce((n, x) => n + x.kills, 0);
  const part = x => {
    const styles = (x.perks && x.perks.styles) || [];
    const nombre = x.riotIdGameName || x.summonerName || "";
    const tag = x.riotIdTagline || "";
    return {
      nombre, tag, yo: x.puuid === puuid,
      inscrito: Boolean(tag) && inscritos.has((nombre + "#" + tag).toLowerCase()),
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
    torneo: t ? { delta: t.delta, sube: t.sube, baja: t.baja, tier: t.tier, division: t.division, pts: t.pts } : null
  };
}

const PAGE = 10;
const FILTERS = { todas: "", "420": "&queue=420", "440": "&queue=440", torneo: null };

async function playerProfile(riotId, filtro, inicio) {
  const reg = findRegistered(riotId);
  if (!reg && !BUSCAR_CUALQUIERA) {
    throw Object.assign(new Error("Solo se puede buscar a los jugadores inscritos en el torneo."), { status: 404 });
  }
  await adoptKey();
  let puuid = reg && reg.jugador.puuid;
  if (!puuid) {
    const acc = await resolveAccount(riotId);
    if (!acc) throw Object.assign(new Error("No existe la cuenta " + riotId + ". Revisa el nombre y el tag."), { status: 404 });
    puuid = acc.puuid;
  }
  const safe = p => p.catch(e => { console.error("Perfil " + riotId + ": " + e.message); return null; });
  const pu = encodeURIComponent(puuid);
  const torneo = reg ? tournamentInfo(reg.pareja, reg.jugador.riotId) : null;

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
  const name = cuenta ? { nombre: cuenta.gameName, tag: cuenta.tagLine } : splitRiotId(riotId);
  return {
    cuenta: { nombre: name.nombre || name.gameName, tag: name.tag || name.tagLine, nivel: invocador ? invocador.summonerLevel : null, icono: invocador ? invocador.profileIconId : null },
    rangos: { solo: rango("RANKED_SOLO_5x5"), flex: rango("RANKED_FLEX_SR") },
    torneo: torneo && Object.assign({}, torneo, { deltas: undefined, partidasTorneo: undefined }),
    filtro, inicio, hayMas,
    partidas: partidas.filter(Boolean).map(m => summarizeMatch(m, puuid, torneo && torneo.deltas, inscritos)).filter(Boolean)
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
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".woff2": "font/woff2", ".json": "application/json"
};
const PUBLIC_DIRS = ["css", "js", "img"];
const PUBLIC_FILES = ["index.html", "admin.html", "jugadores.html", "serf-shells.html", "obs.html"];

function send(res, status, body, headers) {
  res.writeHead(status, Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, headers));
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname).replace(/^\/+/, "") || "index.html"; }
  catch { return send(res, 400, { error: "Dirección no válida" }); }
  if (PUBLIC_FILES.includes(rel + ".html")) rel += ".html";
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

// Valida nombre y Riot IDs; intenta vincular cada cuenta con Riot si hay clave
async function readPairInput(body, existing) {
  const nombre = String(body.nombre || "").trim().slice(0, 40);
  if (!nombre) throw badRequest("La pareja necesita un nombre");
  if (!Array.isArray(body.jugadores) || body.jugadores.length !== 2) throw badRequest("Cada pareja tiene exactamente 2 jugadores");
  const ids = body.jugadores.map(cleanRiotId);
  if (ids[0].toLowerCase() === ids[1].toLowerCase()) throw badRequest("Los dos jugadores no pueden ser la misma cuenta");

  for (const other of DB.parejas) {
    if (existing && other.id === existing.id) continue;
    for (const j of other.jugadores) {
      if (ids.some(id => id.toLowerCase() === j.riotId.toLowerCase())) throw badRequest(j.riotId + " ya está en la pareja «" + other.nombre + "»");
    }
  }

  const avisos = [];
  const jugadores = [];
  const epoch = idsEpoch;
  for (const riotId of ids) {
    const prev = existing && existing.jugadores.find(j => j.riotId.toLowerCase() === riotId.toLowerCase());
    let puuid = prev ? prev.puuid : null;
    if (!puuid && RIOT_KEY) {
      try { puuid = await resolvePuuid(riotId); }
      catch (e) {
        if (/No existe/.test(e.message)) throw badRequest(e.message + " (revisa nombre y tag)");
        avisos.push(e.message);
      }
    }
    jugadores.push({ riotId, puuid: puuid || null });
  }
  if (epoch !== idsEpoch) jugadores.forEach(j => { j.puuid = null; }); // se vinculan en la próxima búsqueda
  if (!RIOT_KEY) avisos.push("Sin clave de Riot: las cuentas se vincularán cuando configures RIOT_API_KEY.");
  return { nombre, jugadores, avisos };
}

function findPair(id) {
  const p = DB.parejas.find(x => x.id === id);
  if (!p) throw Object.assign(new Error("Esa pareja ya no existe"), { status: 404 });
  return p;
}

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (pathname === "/api/torneo" && method === "GET") return send(res, 200, publicView());
  if (pathname.startsWith("/api/serf/")) return serf.handlePublic(req, res, pathname);

  if (pathname === "/api/jugadores" && method === "GET") {
    const pos = positions();
    const cfg = DB.config.puntos;
    const list = [];
    for (const p of DB.parejas) {
      const sim = Rules.simulate(history(p), cfg);
      for (const j of p.jugadores) {
        list.push({ riotId: j.riotId, pareja: p.nombre, puesto: pos[p.id], tier: sim.tier, division: sim.division, pts: sim.pts });
      }
    }
    list.sort((a, b) => a.puesto - b.puesto);
    return send(res, 200, { buscarCualquiera: BUSCAR_CUALQUIERA, jugadores: list });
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
    for (const p of DB.parejas) {
      const antes = p.partidas.length;
      p.partidas = p.partidas.filter(m => {
        if (m.origen !== "riot") return true;
        const t = m.empezada || m.fecha;
        return t >= ini && t <= fin;
      });
      quitadas += antes - p.partidas.length;
    }
    save();
    return send(res, 200, { quitadas, estado: adminView() });
  }

  if (parts[0] === "parejas") {
    if (parts.length === 1 && method === "POST") {
      const input = await readPairInput(await readBody(req), null);
      DB.parejas.push({ id: crypto.randomUUID(), nombre: input.nombre, jugadores: input.jugadores, partidas: [], ignoradas: [], posAnterior: null });
      serf.sync();
      save();
      return send(res, 201, { avisos: input.avisos, estado: adminView() });
    }
    const id = parts[1];
    if (parts.length === 2 && method === "PUT") {
      const input = await readPairInput(await readBody(req), findPair(id));
      const p = findPair(id); // puede haberse borrado mientras se consultaba Riot
      p.nombre = input.nombre;
      // Quien sigue en la pareja conserva su enlace y sus castigos. Quien entra nuevo estrena el suyo, y cambia el
      // de OBS para que el jugador anterior deje de verlo. Las conchas son del dúo y no se tocan
      const nuevos = [];
      p.jugadores = input.jugadores.map(j => {
        const prev = p.jugadores.find(x => x.riotId.toLowerCase() === j.riotId.toLowerCase());
        if (!prev) nuevos.push(j.riotId);
        return Object.assign({}, prev, j);
      });
      if (nuevos.length) {
        serf.changeObsLink(p);
        input.avisos.push("Jugadores nuevos: " + nuevos.join(" y ") + ". Mándales su enlace personal; el enlace de OBS del dúo también ha cambiado.");
      }
      serf.sync();
      save();
      return send(res, 200, { avisos: input.avisos, estado: adminView() });
    }
    if (parts.length === 2 && method === "DELETE") {
      findPair(id);
      DB.parejas = DB.parejas.filter(x => x.id !== id);
      serf.sync();
      save();
      return send(res, 200, { estado: adminView() });
    }
    if (parts[2] === "partidas" && parts.length === 3 && method === "POST") {
      const p = findPair(id);
      const body = await readBody(req);
      if (typeof body.win !== "boolean") throw badRequest("Indica si fue victoria o derrota");
      p.partidas.push({ id: "manual-" + crypto.randomUUID(), win: body.win, fecha: Date.now(), origen: "manual" });
      save();
      return send(res, 201, { estado: adminView() });
    }
    if (parts[2] === "partidas" && parts.length === 4 && method === "DELETE") {
      const p = findPair(id);
      const mid = decodeURIComponent(parts[3]);
      const m = p.partidas.find(x => x.id === mid);
      if (!m) throw Object.assign(new Error("Esa partida ya no existe"), { status: 404 });
      p.partidas = p.partidas.filter(x => x.id !== mid);
      if (m.origen === "riot") p.ignoradas.push(mid); // que no vuelva en la próxima sincronización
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
  if (SIN_VOLUMEN) console.warn("AVISO: este servicio de Railway no tiene volumen. Los datos se BORRARÁN en la próxima actualización.");
  console.log("DuoDownQChallenge en http://" + (HOST === "0.0.0.0" ? "localhost" : HOST) + ":" + PORT);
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
