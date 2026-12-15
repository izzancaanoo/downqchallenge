/*
 * DownQClipper: los clips que el bot crea solo en los directos de los jugadores.
 *
 * El bot (proyecto DownQClipper) tiene una API pública y avisa con un webhook firmado. Aquí se usan las dos:
 * - Cada CADA_MS se le piden todos los clips publicados y los canales donde está activo. Con eso basta para que
 *   funcione, aunque el webhook no esté configurado o se haya perdido algún aviso.
 * - El webhook (POST /api/webhooks/downqclipper) hace que un clip nuevo salga al momento, y que uno rechazado
 *   desaparezca, sin esperar a la siguiente consulta.
 *
 * Configuración en .env:
 *   CLIPPER_URL=https://clipper.downqchallenge.com       dirección del bot (sin barra final)
 *   CLIPPER_WEBHOOK_SECRET=…                              el mismo valor que WEB_WEBHOOK_SECRET en el bot (≥ 32 caracteres)
 *   CLIPPER_TORNEO=                                       opcional: solo los clips de esa edición (su slug en el bot)
 *
 * Los clips se guardan en clips.json, en la carpeta de datos, para enseñarlos aunque el bot esté caído.
 * El vídeo no se descarga nunca: la web lo enseña con el reproductor oficial de Twitch (condiciones de Twitch).
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const CADA_MS = 5 * 60e3;
const MAX_CLIPS = 1000; // tope por si algo va mal: el torneo dura una semana
const TOLERANCIA_S = 300; // el webhook lleva la hora: más de 5 min de diferencia se rechaza (anti-repetición)
const CLIP_ID = /^[A-Za-z0-9_-]{1,100}$/;
const LOGIN = /^[a-z0-9_]{3,25}$/;

module.exports = function createClipper({ dataDir, getPlayers }) {
  const FILE = path.join(dataDir, "clips.json");
  const BASE = (process.env.CLIPPER_URL || "").trim().replace(/\/+$/, "");
  const SECRET = (process.env.CLIPPER_WEBHOOK_SECRET || "").trim();
  const TORNEO = (process.env.CLIPPER_TORNEO || "").trim();

  let store = readStore(); // { clips: { id: clip }, bajas: { id: fecha del aviso }, sincronizado }
  let canales = new Map(); // login -> { activo, directo }
  let estado = BASE ? "sin-comprobar" : "sin-configurar"; // sin-configurar | sin-comprobar | ok | error
  let ultimoError = null;
  let ultimoWebhook = null;
  let timer = null;

  const URL_MAL = Boolean(BASE) && !/^https?:\/\//.test(BASE);
  if (URL_MAL) { estado = "error"; ultimoError = "CLIPPER_URL tiene que empezar por https://"; }
  if (SECRET && SECRET.length < 32) console.warn("AVISO: CLIPPER_WEBHOOK_SECRET tiene menos de 32 caracteres; el bot no lo aceptará.");

  function readStore() {
    try {
      const d = JSON.parse(fs.readFileSync(FILE, "utf8"));
      if (d && typeof d.clips === "object") return { clips: d.clips, bajas: d.bajas || {}, sincronizado: d.sincronizado || null };
    } catch { /* sin archivo todavía */ }
    return { clips: {}, bajas: {}, sincronizado: null };
  }
  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(store));
    fs.renameSync(tmp, FILE);
  }

  const https = v => (typeof v === "string" && /^https:\/\//.test(v) ? v : null);
  const text = (v, max) => String(v == null ? "" : v).slice(0, max);
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const date = v => (v && !isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

  // Del objeto Clip del bot, solo lo que enseña la web. Lo que no encaja, fuera
  function normalize(c) {
    if (!c || !CLIP_ID.test(String(c.twitchClipId || "")) || typeof c.id !== "string") return null;
    const s = c.streamer || {};
    const login = String(s.login || "").toLowerCase();
    if (!LOGIN.test(login)) return null;
    return {
      id: text(c.id, 64),
      twitchClipId: c.twitchClipId,
      url: https(c.url) || "https://clips.twitch.tv/" + c.twitchClipId,
      miniatura: https(c.thumbnailUrl),
      titulo: text(c.title, 140),
      motivo: text(c.reason, 60),
      duracion: num(c.durationSec) || null,
      vistas: num(c.viewCount),
      score: Math.round(num(c.score) * 10) / 10,
      canal: login,
      canalNombre: text(s.displayName || login, 40),
      avatar: https(s.profileImageUrl),
      juego: text(c.session && c.session.gameName, 60),
      creado: date(c.createdAt) || date(c.detectedAt),
      publicado: date(c.publishedAt) || date(c.createdAt) || new Date().toISOString()
    };
  }

  /* ---------- Consulta periódica a la API pública ---------- */

  async function getJson(pathAndQuery) {
    const r = await fetch(BASE + pathAndQuery, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15e3) });
    if (!r.ok) throw new Error("DownQClipper respondió " + r.status + " a " + pathAndQuery.split("?")[0]);
    return r.json();
  }

  async function allClips() {
    const out = {};
    let cursor = null, n = 0;
    do {
      const q = "?limit=50" + (TORNEO ? "&tournament=" + encodeURIComponent(TORNEO) : "") + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
      const page = await getJson("/api/clips" + q);
      for (const c of page.data || []) {
        const clip = normalize(c);
        if (clip) { out[clip.id] = clip; n++; }
      }
      cursor = page.nextCursor || null;
    } while (cursor && n < MAX_CLIPS);
    return out;
  }

  let running = null;
  function refresh() {
    if (!running) running = doRefresh().finally(() => { running = null; });
    return running;
  }
  async function doRefresh() {
    if (!BASE || URL_MAL) return;
    try {
      const [clips, chans] = await Promise.all([allClips(), getJson("/api/channels")]);
      // La lista completa manda: así desaparecen los clips rechazados aunque se perdiera su webhook
      store.clips = clips;
      for (const id of Object.keys(clips)) delete store.bajas[id];
      store.sincronizado = new Date().toISOString();
      save();
      canales = new Map((chans.data || []).filter(c => LOGIN.test(String(c.login || "")))
        .map(c => [c.login.toLowerCase(), { activo: Boolean(c.enabled), directo: Boolean(c.live) }]));
      estado = "ok"; ultimoError = null;
    } catch (e) {
      estado = "error";
      ultimoError = e.name === "TimeoutError" ? "DownQClipper no contesta" : e.message;
      console.error("DownQClipper: " + ultimoError);
    }
  }

  function start() {
    if (!BASE || URL_MAL) return;
    clearInterval(timer);
    timer = setInterval(() => refresh().catch(() => {}), CADA_MS);
    refresh().catch(() => {});
  }

  /* ---------- Webhook del bot ---------- */

  function readRaw(req, maxBytes) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", c => {
        size += c.length;
        if (size > maxBytes) { reject(Object.assign(new Error("Petición demasiado grande"), { status: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  function validSignature(ts, raw, sig) {
    const t = Number(ts);
    if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > TOLERANCIA_S) return false;
    const expected = Buffer.from("sha256=" + crypto.createHmac("sha256", SECRET).update(ts + "." + raw).digest("hex"));
    const given = Buffer.from(String(sig || ""));
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  // Devuelve [estado HTTP, cuerpo]. El bot reintenta si no recibe 2xx en 10 s
  async function handleWebhook(req) {
    if (!SECRET) return [503, { error: "Falta CLIPPER_WEBHOOK_SECRET en .env" }];
    const raw = await readRaw(req, 256 * 1024);
    // La firma va sobre el cuerpo tal cual llega: por eso no se usa readBody, que lo interpreta antes
    if (!validSignature(req.headers["x-downq-timestamp"], raw, req.headers["x-downq-signature"])) return [401, { error: "Firma no válida" }];
    let payload;
    try { payload = JSON.parse(raw); } catch { return [400, { error: "JSON no válido" }]; }
    const event = req.headers["x-downq-event"] || payload.event;
    const clip = normalize(payload.data);
    if (!clip) return [400, { error: "Clip no válido" }];
    if (TORNEO && payload.data.tournament && payload.data.tournament.slug !== TORNEO) return [202, { ignorado: "otra edición" }];

    // Los reintentos pueden llegar desordenados: un aviso más viejo que el último aplicado a ese clip no cuenta
    // (por eso se recuerda cuándo se quitó cada clip). Repetir el mismo aviso no hace daño: guardar o quitar otra
    // vez da lo mismo, así que no hace falta deduplicar
    if (event !== "clip.published" && event !== "clip.unpublished") return [202, { ignorado: event }];
    const at = date(payload.createdAt) || new Date().toISOString();
    const prev = store.clips[clip.id];
    const last = (prev && prev.aviso) || store.bajas[clip.id] || "";
    if (last > at) return [200, { ok: true, viejo: true }];

    if (event === "clip.published") {
      store.clips[clip.id] = Object.assign(clip, { aviso: at });
      delete store.bajas[clip.id];
    } else {
      delete store.clips[clip.id];
      store.bajas[clip.id] = at;
      const ids = Object.keys(store.bajas);
      if (ids.length > MAX_CLIPS) ids.sort((a, b) => (store.bajas[a] < store.bajas[b] ? -1 : 1)).slice(0, ids.length - MAX_CLIPS).forEach(id => delete store.bajas[id]);
    }
    save();
    ultimoWebhook = new Date().toISOString();
    console.log("DownQClipper: " + event + " · " + clip.canal + " · " + clip.titulo);
    return [200, { ok: true }];
  }

  /* ---------- Aviso de SERF SHELLS al bot ---------- */

  // El OBS de un jugador acaba de enseñar el resultado de una concha: el bot clipea su directo.
  // Firmado igual que su webhook y con el mismo secreto. Solo dos intentos rápidos: un clip pedido tarde
  // ya no tendría la ruleta (Twitch graba lo que acaba de pasar)
  async function avisarConcha(concha) {
    if (!BASE || URL_MAL || SECRET.length < 32 || !concha.twitch || !LOGIN.test(concha.twitch.toLowerCase())) return;
    const raw = JSON.stringify(concha);
    for (let intento = 1; intento <= 2; intento++) {
      try {
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = "sha256=" + crypto.createHmac("sha256", SECRET).update(ts + "." + raw).digest("hex");
        const r = await fetch(BASE + "/api/shells", {
          method: "POST", body: raw, signal: AbortSignal.timeout(5e3),
          headers: { "Content-Type": "application/json", "X-DownQ-Timestamp": ts, "X-DownQ-Signature": sig }
        });
        if (r.ok) { console.log("DownQClipper: concha " + concha.id + " · " + concha.twitch + " · " + ((await r.json()).status || r.status)); return; }
        if (r.status < 500) { console.error("DownQClipper rechazó el aviso de concha: " + r.status); return; }
        throw new Error("respondió " + r.status);
      } catch (e) {
        if (intento === 2) console.error("DownQClipper: no se pudo avisar de la concha (" + (e.name === "TimeoutError" ? "no contesta" : e.message) + ")");
        else await new Promise(r => setTimeout(r, 1500));
      }
    }
  }

  /* ---------- Lo que ven la web y el panel ---------- */

  // Une cada clip con su jugador del torneo (por el canal de Twitch) para enseñar su nombre de torneo
  function publicClips() {
    const byLogin = new Map(getPlayers().filter(p => p.twitch).map(p => [p.twitch, p]));
    return Object.values(store.clips).map(c => {
      const p = byLogin.get(c.canal);
      return {
        id: c.id, twitchClipId: c.twitchClipId, url: c.url, miniatura: c.miniatura, titulo: c.titulo, motivo: c.motivo,
        duracion: c.duracion, vistas: c.vistas, score: c.score, juego: c.juego, publicado: c.publicado,
        canal: c.canal, avatar: c.avatar,
        jugador: p ? p.nombre : c.canalNombre, riotId: p ? p.riotId : null
      };
    }).sort((a, b) => (a.publicado < b.publicado ? 1 : -1));
  }

  return {
    start, refresh, handleWebhook, publicClips,
    avisarConcha: concha => { avisarConcha(concha).catch(() => {}); },
    // Si el bot está activo en ese canal y el enlace para que el streamer lo active (OAuth de Twitch en el bot)
    channelView(login) {
      if (!BASE || !login) return null;
      const c = canales.get(login);
      return { activo: Boolean(c && c.activo), dadoDeAlta: Boolean(c), alta: BASE + "/auth/twitch?channel=" + encodeURIComponent(login) };
    },
    adminView() {
      return {
        configurado: Boolean(BASE), url: BASE || null, webhook: Boolean(SECRET), torneo: TORNEO || null,
        estado, ultimoError, sincronizado: store.sincronizado, ultimoWebhook,
        clips: Object.keys(store.clips).length,
        canalesActivos: [...canales.values()].filter(c => c.activo).length
      };
    }
  };
};
