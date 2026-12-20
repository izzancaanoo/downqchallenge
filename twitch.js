/*
 * Directos de Twitch: quién de los inscritos está emitiendo ahora mismo.
 *
 * Usa la API oficial (Helix) con una app de dev.twitch.tv: Client ID y Client Secret.
 * Se pueden poner en .env (TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET) o pegar en el panel de admin;
 * los del panel se guardan en el volumen (twitch.json) y mandan sobre los de .env.
 * También guarda la foto de perfil de cada canal (para el ranking); se vuelve a pedir cada FOTOS_MS.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const CADA_MS = 60e3; // cada cuánto se pregunta a Twitch
const FOTOS_MS = 6 * 3600e3; // las fotos de perfil cambian poco
const LOGIN = /^[a-z0-9_]{3,25}$/;

module.exports = function createTwitch({ dataDir, getLogins }) {
  const FILE = path.join(dataDir, "twitch.json");
  let creds = readCreds();
  let token = null; // { value, until }
  let live = new Map(); // login -> { titulo, juego, espectadores, desde }
  let fotos = new Map(); // login -> URL de su foto de perfil
  let fotosHasta = 0;
  let estado = creds ? "sin-comprobar" : "sin-clave"; // sin-clave | sin-comprobar | ok | rechazada | error
  let ultimoError = null;
  let comprobado = null;
  let timer = null;

  function readCreds() {
    try {
      const c = JSON.parse(fs.readFileSync(FILE, "utf8"));
      if (c.id && c.secret) return { id: c.id, secret: c.secret };
    } catch { /* sin archivo: se miran las variables */ }
    const id = (process.env.TWITCH_CLIENT_ID || "").trim(), secret = (process.env.TWITCH_CLIENT_SECRET || "").trim();
    return id && secret ? { id, secret } : null;
  }

  async function getToken(c, force) {
    if (!force && token && token.until > Date.now() && c === creds) return token.value;
    const url = "https://id.twitch.tv/oauth2/token?client_id=" + encodeURIComponent(c.id) +
      "&client_secret=" + encodeURIComponent(c.secret) + "&grant_type=client_credentials";
    const r = await fetch(url, { method: "POST", signal: AbortSignal.timeout(10e3) });
    if (r.status === 400 || r.status === 401 || r.status === 403) throw Object.assign(new Error("Twitch rechaza el Client ID o el Client Secret"), { rechazada: true });
    if (!r.ok) throw new Error("Twitch respondió " + r.status + " al pedir acceso");
    const d = await r.json();
    const t = { value: d.access_token, until: Date.now() + Math.max(60, (d.expires_in || 3600) - 300) * 1000 };
    if (c === creds) token = t;
    return t.value;
  }

  async function helix(url) {
    let r;
    for (let intento = 0; intento < 2; intento++) {
      const tk = await getToken(creds, intento > 0);
      r = await fetch(url, {
        headers: { "Client-Id": creds.id, Authorization: "Bearer " + tk },
        signal: AbortSignal.timeout(10e3)
      });
      if (r.status !== 401) break; // token caducado: se pide otro y se repite una vez
    }
    if (r.status === 401) throw Object.assign(new Error("Twitch rechaza el Client ID o el Client Secret"), { rechazada: true });
    if (!r.ok) throw new Error("Twitch respondió " + r.status);
    return r.json();
  }

  async function users(logins) {
    const out = new Map();
    for (let i = 0; i < logins.length; i += 100) {
      const q = logins.slice(i, i + 100).map(l => "login=" + encodeURIComponent(l)).join("&");
      const d = await helix("https://api.twitch.tv/helix/users?" + q);
      for (const u of d.data || []) if (u.profile_image_url) out.set(u.login.toLowerCase(), u.profile_image_url);
    }
    return out;
  }

  async function streams(logins) {
    const out = new Map();
    for (let i = 0; i < logins.length; i += 100) {
      const q = logins.slice(i, i + 100).map(l => "user_login=" + encodeURIComponent(l)).join("&");
      const d = await helix("https://api.twitch.tv/helix/streams?first=100&" + q);
      for (const s of d.data || []) {
        if (s.type !== "live") continue;
        out.set(s.user_login.toLowerCase(), { titulo: s.title || "", juego: s.game_name || "", espectadores: s.viewer_count || 0, desde: s.started_at });
      }
    }
    return out;
  }

  let running = null;
  function refresh() {
    if (!running) running = doRefresh().finally(() => { running = null; });
    return running;
  }
  async function doRefresh() {
    const logins = [...new Set(getLogins().filter(Boolean))];
    if (!creds || !logins.length) { live = new Map(); return; }
    try {
      live = await streams(logins);
      estado = "ok"; ultimoError = null; comprobado = new Date().toISOString();
      // Fotos: cada FOTOS_MS, o antes si hay un canal nuevo
      if (Date.now() > fotosHasta || logins.some(l => !fotos.has(l))) {
        try { fotos = await users(logins); fotosHasta = Date.now() + FOTOS_MS; }
        catch (e) { console.error("Twitch (fotos): " + e.message); } // los directos sí han ido bien
      }
    } catch (e) {
      estado = e.rechazada ? "rechazada" : "error";
      ultimoError = e.message;
      if (e.rechazada) live = new Map();
      console.error("Twitch: " + e.message);
    }
  }

  function start() {
    clearInterval(timer);
    timer = setInterval(() => refresh().catch(() => {}), CADA_MS);
    refresh().catch(() => {});
  }

  return {
    start, refresh,
    // Acepta el nombre, @nombre o el enlace del canal. Vacío = sin canal
    clean(v) {
      let s = String(v || "").trim().toLowerCase();
      if (!s) return "";
      s = s.replace(/^https?:\/\//, "").replace(/^(www\.|m\.)?twitch\.tv\//, "").replace(/^@/, "").replace(/[/?#].*$/, "");
      return LOGIN.test(s) ? s : null;
    },
    live(login) { return (login && live.get(login)) || null; },
    foto(login) { return (login && fotos.get(login)) || null; },
    // Comprueba las credenciales con Twitch y, si valen, las guarda
    async setCreds(id, secret) {
      const c = { id: String(id || "").trim(), secret: String(secret || "").trim() };
      if (!/^[a-z0-9]{20,40}$/i.test(c.id) || !/^[a-z0-9]{20,40}$/i.test(c.secret)) {
        throw Object.assign(new Error("Eso no parece un Client ID y un Client Secret de Twitch (son 30 letras y números cada uno)"), { status: 400 });
      }
      try { await getToken(c, true); }
      catch (e) { throw Object.assign(e, { status: e.rechazada ? 400 : 502 }); }
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(c), { mode: 0o600 });
      creds = c; token = null; estado = "ok"; ultimoError = null; // Twitch acaba de aceptarlas
      start();
      await running;
    },
    adminView() {
      return {
        configurado: Boolean(creds), estado, ultimoError, comprobado,
        clientId: creds ? creds.id.slice(0, 4) + "…" + creds.id.slice(-4) : null,
        enDirecto: live.size
      };
    }
  };
};
