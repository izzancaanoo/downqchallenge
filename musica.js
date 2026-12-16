/*
 * DownQMusic en la web: widget de OBS «Qué suena» (obs-musica.html) con la canción de Spotify o YouTube Music.
 *
 * Fuentes de cada jugador (se vinculan en widgets.html, con su enlace personal de SERF SHELLS):
 *   - Spotify: OAuth oficial. El organizador pega en el panel de admin el Client ID y el Client Secret de una app de
 *     developer.spotify.com (o SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET en .env). El jugador pulsa «Vincular» y
 *     autoriza con su cuenta; se guarda su refresh token y la web pregunta a Spotify qué suena mientras su widget
 *     esté abierto en algún OBS.
 *   - YouTube Music (y cualquier reproductor de escritorio): no tiene API, así que le avisa un «puente» con la clave
 *     de música del jugador (POST /api/musica/estado):
 *       · el DownQ Client (lo más fácil: lee Spotify o YouTube Music del control multimedia de Windows y avisa
 *         con la clave personal de SERF SHELLS que el jugador ya pegó en él; no hay que vincular nada)
 *       · el userscript que sirve /api/musica/script/<clave>/downqmusic.user.js (Tampermonkey en music.youtube.com)
 *       · la app DownQMusic de Linux: ./start.sh --web https://<web> --clave <clave>
 *
 * Los datos (tokens de Spotify y claves de música) van en musica.json del volumen, aparte de torneo.json.
 * La clave de música solo sirve para decir qué suena: si se filtra, el jugador la cambia desde la web.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const SCOPES = "user-read-currently-playing user-read-playback-state";
const VISTO_MS = 60e3;      // se pregunta a Spotify mientras el widget haya pedido datos en el último minuto
const PUENTE_MS = 20e3;     // un puente que lleva 20 s sin avisar se da por cerrado
const ESTADO_MS = 10 * 60e3; // tiempo para completar la autorización de Spotify
const ART_MAX = 400 * 1024;  // portada subida por el puente (base64)
const TXT = 300;

module.exports = function createMusica({ dataDir, getPlayers, send, readBody }) {
  const FILE = path.join(dataDir, "musica.json");
  const fail = (status, msg) => Object.assign(new Error(msg), { status });
  const newKey = () => crypto.randomBytes(24).toString("base64url");

  let store = readStore(); // { app: {id, secret} | null, jugadores: { [id]: { clave, spotify: { refresh, cuenta, desde } | null } } }
  const envApp = () => {
    const id = (process.env.SPOTIFY_CLIENT_ID || "").trim(), secret = (process.env.SPOTIFY_CLIENT_SECRET || "").trim();
    return id && secret ? { id, secret } : null;
  };
  const app = () => store.app || envApp();
  let appEstado = app() ? "sin-comprobar" : "sin-clave"; // sin-clave | sin-comprobar | ok | rechazada
  let ultimoError = null;

  // En memoria
  const visto = new Map();    // jugadorId -> última vez que su widget pidió datos
  const spot = new Map();     // jugadorId -> { track, at, next, access, until, error }
  const puente = new Map();   // jugadorId -> { track, at, origen, art: { buf, type, hash } }
  const estados = new Map();  // state de OAuth -> { jugador, redirect, until }
  let pausaHasta = 0;         // Spotify ha pedido esperar (429)

  function readStore() {
    try {
      const d = JSON.parse(fs.readFileSync(FILE, "utf8"));
      return { app: d.app && d.app.id && d.app.secret ? d.app : null, jugadores: d.jugadores || {} };
    } catch { return { app: null, jugadores: {} }; }
  }
  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  }

  const players = () => getPlayers();
  const bearer = req => (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  const isKey = k => typeof k === "string" && k.length >= 32;
  function datos(j) {
    let d = store.jugadores[j.id];
    if (!d) { d = store.jugadores[j.id] = { clave: newKey(), spotify: null }; save(); }
    return d;
  }
  function byPlayerKey(req) {
    const k = bearer(req);
    const j = isKey(k) ? players().find(x => x.claveJugador === k) : null;
    if (!j) throw fail(401, "Este enlace ya no es válido. Pide uno nuevo al organizador.");
    return j;
  }
  function byObsKey(k) {
    const j = isKey(k) ? players().find(x => x.claveObs === k) : null;
    if (!j) throw fail(403, "Este enlace ya no vale. Cópialo otra vez de la página «Widgets OBS».");
    return j;
  }
  // Vale la clave de música (script y app de Linux) o la personal de SERF SHELLS, que ya tiene el DownQ Client
  function byMusicKey(k) {
    if (!isKey(k)) return null;
    const j = players().find(x => x.claveJugador === k);
    if (j) return j;
    for (const j of players()) { const d = store.jugadores[j.id]; if (d && d.clave === k) return j; }
    return null;
  }
  // Dirección pública de la web (para la vuelta de Spotify y el userscript)
  function origin(req) {
    if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, "");
    const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || "http";
    return proto + "://" + req.headers.host;
  }

  /* ------------------------------------------------------------- Spotify */

  async function tokenRequest(c, params) {
    const r = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + Buffer.from(c.id + ":" + c.secret).toString("base64") },
      body: new URLSearchParams(params), signal: AbortSignal.timeout(10e3)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error_description || d.error || "Spotify respondió " + r.status), { status: r.status, code: d.error });
    return d;
  }

  async function accessToken(j) {
    const s = spot.get(j.id) || {};
    if (s.access && s.until > Date.now()) return s.access;
    const d = datos(j), c = app();
    if (!c) throw new Error("sin app");
    try {
      const t = await tokenRequest(c, { grant_type: "refresh_token", refresh_token: d.spotify.refresh });
      if (t.refresh_token) { d.spotify.refresh = t.refresh_token; save(); }
      spot.set(j.id, Object.assign(s, { access: t.access_token, until: Date.now() + Math.max(60, (t.expires_in || 3600) - 120) * 1000 }));
      return t.access_token;
    } catch (e) {
      if (e.code === "invalid_grant") { // el jugador quitó el permiso en Spotify
        d.spotify = null; save(); spot.delete(j.id);
        throw new Error("Spotify ha quitado el permiso");
      }
      if (e.code === "invalid_client") { appEstado = "rechazada"; ultimoError = "Spotify rechaza el Client ID o el Client Secret"; }
      throw e;
    }
  }

  function spotifyTrack(d) {
    const it = d && d.item;
    if (!it) return null;
    const episodio = it.type === "episode";
    const imgs = (episodio ? it.images || (it.show && it.show.images) : it.album && it.album.images) || [];
    return {
      source: "spotify", sourceLabel: "Spotify",
      status: d.is_playing ? "Playing" : "Paused",
      title: it.name || "",
      artist: episodio ? (it.show && it.show.name) || "" : (it.artists || []).map(a => a.name).join(", "),
      album: episodio ? "" : (it.album && it.album.name) || "",
      artUrl: (imgs[0] && imgs[0].url) || "",
      length: (it.duration_ms || 0) / 1000,
      position: (d.progress_ms || 0) / 1000
    };
  }

  async function pollSpotify(j) {
    const s = spot.get(j.id) || {};
    spot.set(j.id, s);
    let wait = 5000;
    try {
      const tk = await accessToken(j);
      const r = await fetch("https://api.spotify.com/v1/me/player/currently-playing?additional_types=track,episode", {
        headers: { Authorization: "Bearer " + tk }, signal: AbortSignal.timeout(8e3)
      });
      if (r.status === 429) {
        const ra = Math.min(300, Number(r.headers.get("retry-after")) || 30);
        pausaHasta = Date.now() + ra * 1000;
        s.next = pausaHasta;
        return;
      }
      if (r.status === 401) { s.access = null; wait = 1000; }
      else if (r.status === 204) { s.track = null; s.at = Date.now(); wait = 8000; }
      else if (r.ok) {
        const t = spotifyTrack(await r.json());
        s.track = t; s.at = Date.now(); s.error = null;
        if (!t) wait = 8000;
        else if (t.status === "Playing" && t.length) {
          // Si la canción está a punto de acabar, se pregunta justo al terminar para pillar la siguiente
          const queda = (t.length - t.position) * 1000;
          wait = queda < wait ? Math.max(1000, queda + 700) : wait;
        } else wait = 6000;
      } else if (r.status === 403) { s.error = "Spotify no deja leer esta cuenta (¿está añadida en la app?)"; wait = 60e3; }
      else { s.error = "Spotify respondió " + r.status; wait = 15e3; }
    } catch (e) {
      s.error = e.message; wait = 20e3;
    }
    s.next = Date.now() + wait;
  }

  let polling = false;
  async function tick() {
    if (polling || !app() || Date.now() < pausaHasta) return;
    polling = true;
    try {
      const now = Date.now();
      const due = players().filter(j => {
        const d = store.jugadores[j.id];
        if (!d || !d.spotify || now - (visto.get(j.id) || 0) > VISTO_MS) return false;
        const s = spot.get(j.id);
        return !s || !s.next || s.next <= now;
      });
      await Promise.all(due.map(pollSpotify));
    } finally { polling = false; }
  }
  setInterval(() => tick().catch(e => console.error("Spotify: " + e.message)), 1000).unref();

  /* ------------------------------------------------------ elegir canción */

  const PRIORIDAD = { spotify: 0, ytmusic: 1, youtube: 2, other: 3 };
  // Posición interpolada al momento actual
  function ahora(t, at) {
    if (!t) return null;
    let pos = t.position + (t.status === "Playing" ? (Date.now() - at) / 1000 : 0);
    if (t.length) pos = Math.min(pos, t.length);
    return Object.assign({}, t, { position: pos });
  }
  function actual(j) {
    const c = [];
    const s = spot.get(j.id), d = store.jugadores[j.id];
    if (d && d.spotify && s && s.track) c.push({ t: ahora(s.track, s.at), at: s.at });
    const p = puente.get(j.id);
    if (p && p.track && Date.now() - p.at < PUENTE_MS) c.push({ t: ahora(p.track, p.at), at: p.at });
    if (!c.length) return null;
    const playing = c.filter(x => x.t.status === "Playing");
    if (playing.length) return playing.sort((a, b) => (PRIORIDAD[a.t.source] ?? 9) - (PRIORIDAD[b.t.source] ?? 9))[0].t;
    return c.sort((a, b) => b.at - a.at)[0].t;
  }

  /* -------------------------------------------------------------- puente */

  const txt = v => String(v == null ? "" : v).slice(0, TXT);
  const num = v => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.min(Number(v), 24 * 3600) : 0);
  const SOURCES = { spotify: "Spotify", ytmusic: "YouTube Music", youtube: "YouTube", other: "" };

  function cleanPush(body) {
    const title = txt(body.title).trim();
    if (!title) return null;
    const source = Object.prototype.hasOwnProperty.call(SOURCES, body.source) ? body.source : "other";
    const art = /^https:\/\/[^\s"'<>]+$/.test(String(body.artUrl || "")) ? String(body.artUrl).slice(0, 1000) : "";
    return {
      source, sourceLabel: SOURCES[source] || txt(body.sourceLabel).slice(0, 40) || "Música",
      status: body.status === "Playing" ? "Playing" : "Paused",
      title, artist: txt(body.artist), album: txt(body.album), artUrl: art,
      length: num(body.length), position: num(body.position)
    };
  }

  async function push(req, res) {
    const j = byMusicKey(bearer(req));
    if (!j) throw fail(401, "Clave de música no válida. Cópiala otra vez de la página «Widgets OBS».");
    const body = await readBody(req, ART_MAX + 16 * 1024);
    const prev = puente.get(j.id) || {};
    if (prev.at && Date.now() - prev.at < 400) return send(res, 429, { error: "Demasiado seguido" });
    const t = body.title === undefined && body.track !== undefined ? (body.track ? cleanPush(body.track) : null) : cleanPush(body);
    const p = { track: t, at: Date.now(), origen: txt(body.origen).slice(0, 40) || "puente", art: prev.art };
    // Portada subida (la app de escritorio la tiene en un archivo local): se sirve desde aquí
    if (t && typeof body.artData === "string" && body.artData) {
      const m = body.artData.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
      if (m && m[2].length <= ART_MAX) {
        const buf = Buffer.from(m[2], "base64");
        p.art = { buf, type: m[1], hash: crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12) };
      }
    }
    // artLocal: la canción tiene la portada que se subió antes (la app solo la manda cuando cambia)
    if (t && !t.artUrl && (body.artLocal || body.artData) && p.art) t.artUrl = "local";
    puente.set(j.id, p);
    return send(res, 200, { ok: true });
  }

  /* ----------------------------------------------------------- userscript */

  function userscript(req, clave) {
    const base = origin(req);
    const host = new URL(base).hostname;
    return `// ==UserScript==
// @name         DownQMusic · YouTube Music → OBS
// @namespace    downqchallenge
// @version      1.0
// @description  Manda a tu widget de OBS del DownQChallenge la canción que suena en YouTube Music.
// @match        https://music.youtube.com/*
// @grant        GM_xmlhttpRequest
// @connect      ${host}
// @run-at       document-idle
// @noframes
// ==/UserScript==
(function () {
  "use strict";
  var URL_WEB = ${JSON.stringify(base + "/api/musica/estado")};
  var CLAVE = ${JSON.stringify(clave)};
  var last = "", lastSent = 0, lastPos = -1, lastPlaying = false, parado = false;

  function q(sel) { return document.querySelector(sel); }
  function leer() {
    var v = q("video"), md = navigator.mediaSession && navigator.mediaSession.metadata;
    var title = (md && md.title) || (q("ytmusic-player-bar .title") || {}).textContent || "";
    if (!title.trim() || !v) return null;
    var artist = (md && md.artist) || "";
    if (!artist) { var b = q("ytmusic-player-bar .byline"); artist = b ? b.textContent.split("•")[0] : ""; }
    var art = "";
    if (md && md.artwork && md.artwork.length) art = md.artwork[md.artwork.length - 1].src;
    if (!art) { var img = q("ytmusic-player-bar img.image"); art = img ? img.src : ""; }
    return {
      source: "ytmusic", title: title.trim(), artist: artist.trim(), album: (md && md.album) || "",
      artUrl: /^https:/.test(art) ? art : "",
      status: v.paused || v.ended ? "Paused" : "Playing",
      length: isFinite(v.duration) ? v.duration : 0, position: v.currentTime || 0, origen: "userscript"
    };
  }
  function enviar(t) {
    GM_xmlhttpRequest({
      method: "POST", url: URL_WEB, data: JSON.stringify(t || { track: null, origen: "userscript" }),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + CLAVE },
      onload: function (r) { if (r.status === 401) { parado = true; console.warn("[DownQMusic] La clave ya no vale: instala el script otra vez desde «Widgets OBS»."); } }
    });
  }
  setInterval(function () {
    if (parado) return;
    var t = leer();
    var key = t ? [t.title, t.artist, t.status, Math.round(t.length)].join("|") : "";
    var now = Date.now();
    // Avisa al cambiar de canción, al pausar o reanudar, si alguien salta en la canción y cada 5 s para seguir vivo
    var salto = t && lastPos >= 0 && Math.abs(t.position - lastPos - (now - lastSent) / 1000 * (lastPlaying ? 1 : 0)) > 3;
    if (key !== last || salto || now - lastSent > 5000) {
      enviar(t); last = key; lastSent = now;
      lastPos = t ? t.position : -1; lastPlaying = t && t.status === "Playing";
    }
  }, 1000);
  window.addEventListener("pagehide", function () { if (!parado) enviar(null); });
})();
`;
  }

  /* ------------------------------------------------------------- rutas */

  function playerView(j, req) {
    const d = datos(j), s = spot.get(j.id), p = puente.get(j.id);
    visto.set(j.id, Math.max(visto.get(j.id) || 0, Date.now() - VISTO_MS + 15e3)); // la página también enseña qué suena
    return {
      clave: d.clave,
      web: origin(req),
      spotify: {
        disponible: Boolean(app()) && appEstado !== "rechazada",
        vinculado: Boolean(d.spotify), cuenta: d.spotify ? d.spotify.cuenta : null,
        error: d.spotify && s ? s.error || null : null
      },
      puente: p && Date.now() - p.at < PUENTE_MS ? { origen: p.origen, hace: Date.now() - p.at } : null,
      ahora: actual(j)
    };
  }

  async function handlePublic(req, res, pathname) {
    const route = req.method + " " + pathname.slice("/api/musica/".length);
    const query = new URL("http://localhost" + req.url).searchParams;

    // Widget de OBS
    if (route === "GET ahora") {
      const j = byObsKey(query.get("k"));
      visto.set(j.id, Date.now());
      const t = actual(j);
      if (t && t.artUrl === "local") {
        const p = puente.get(j.id);
        t.artUrl = p && p.art ? "api/musica/portada?k=" + encodeURIComponent(query.get("k")) + "&v=" + p.art.hash : "";
      }
      return send(res, 200, { track: t });
    }
    if (route === "GET portada") {
      const j = byObsKey(query.get("k")), p = puente.get(j.id);
      if (!p || !p.art) throw fail(404, "Sin portada");
      res.writeHead(200, { "Content-Type": p.art.type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" });
      return res.end(p.art.buf);
    }

    // Puentes (userscript y app de escritorio)
    if (route === "POST estado") return push(req, res);
    const script = route.match(/^GET script\/([A-Za-z0-9_-]{32,})\/downqmusic\.user\.js$/);
    if (script) {
      if (!byMusicKey(script[1])) throw fail(404, "Este script ya no vale. Instálalo otra vez desde «Widgets OBS».");
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      return res.end(userscript(req, script[1]));
    }

    // Página Widgets OBS (con el enlace personal)
    if (route === "GET yo") return send(res, 200, playerView(byPlayerKey(req), req));
    if (route === "POST clave") { // cambia la clave de música: los puentes con la anterior dejan de funcionar
      const j = byPlayerKey(req);
      datos(j).clave = newKey(); save();
      puente.delete(j.id);
      return send(res, 200, playerView(j, req));
    }
    if (route === "POST spotify/vincular") {
      const j = byPlayerKey(req), c = app();
      if (!c) throw fail(503, "El organizador todavía no ha activado Spotify en la web.");
      const state = crypto.randomBytes(18).toString("base64url");
      // Spotify no acepta «localhost» como vuelta (sí 127.0.0.1); después se vuelve a la página de donde se vino
      const vuelta = origin(req);
      const redirect = vuelta.replace("//localhost", "//127.0.0.1") + "/api/musica/spotify/callback";
      for (const [k, v] of estados) if (v.until < Date.now()) estados.delete(k);
      estados.set(state, { jugador: j.id, redirect, vuelta, until: Date.now() + ESTADO_MS });
      const url = "https://accounts.spotify.com/authorize?" + new URLSearchParams({
        response_type: "code", client_id: c.id, scope: SCOPES, redirect_uri: redirect, state, show_dialog: "true"
      });
      return send(res, 200, { url });
    }
    if (route === "POST spotify/desvincular") {
      const j = byPlayerKey(req);
      datos(j).spotify = null; save(); spot.delete(j.id);
      return send(res, 200, playerView(j, req));
    }
    if (route === "GET spotify/callback") {
      const st = estados.get(query.get("state") || "");
      estados.delete(query.get("state") || "");
      const volver = (estado, msg) => {
        res.writeHead(302, { Location: (st ? st.vuelta : "") + "/widgets.html?spotify=" + estado + (msg ? "&msg=" + encodeURIComponent(msg) : "") + "#musica", "Cache-Control": "no-store" });
        res.end();
      };
      if (!st || st.until < Date.now()) return volver("error", "La autorización ha caducado. Vuelve a pulsar «Vincular Spotify».");
      if (query.get("error")) return volver("error", query.get("error") === "access_denied" ? "Has cancelado la autorización." : "Spotify: " + query.get("error"));
      const j = players().find(x => x.id === st.jugador);
      if (!j) return volver("error", "Ese jugador ya no está en el torneo.");
      try {
        const t = await tokenRequest(app(), { grant_type: "authorization_code", code: query.get("code") || "", redirect_uri: st.redirect });
        let cuenta = null;
        const me = await fetch("https://api.spotify.com/v1/me", { headers: { Authorization: "Bearer " + t.access_token }, signal: AbortSignal.timeout(8e3) });
        if (me.ok) { const m = await me.json(); cuenta = m.display_name || m.id || null; }
        else if (me.status === 403) return volver("error", "Spotify no deja usar esta cuenta todavía: pide al organizador que la añada a la app de Spotify.");
        datos(j).spotify = { refresh: t.refresh_token, cuenta, desde: new Date().toISOString() };
        save();
        appEstado = "ok"; ultimoError = null;
        spot.set(j.id, { access: t.access_token, until: Date.now() + Math.max(60, (t.expires_in || 3600) - 120) * 1000 });
        visto.set(j.id, Date.now());
        return volver("ok");
      } catch (e) {
        console.error("Spotify (vincular): " + e.message);
        return volver("error", "Spotify no ha aceptado la autorización: " + e.message);
      }
    }
    throw fail(404, "No encontrado");
  }

  return {
    handlePublic,
    // Panel de admin: comprueba la app con Spotify y, si vale, la guarda
    async setApp(id, secret) {
      const c = { id: String(id || "").trim(), secret: String(secret || "").trim() };
      if (!/^[a-f0-9]{32}$/i.test(c.id) || !/^[a-f0-9]{32}$/i.test(c.secret)) {
        throw fail(400, "Eso no parece un Client ID y un Client Secret de Spotify (son 32 letras y números cada uno)");
      }
      try { await tokenRequest(c, { grant_type: "client_credentials" }); }
      catch (e) { throw fail(e.status === 400 || e.status === 401 ? 400 : 502, e.status === 400 || e.status === 401 ? "Spotify rechaza el Client ID o el Client Secret" : e.message); }
      const cambia = !store.app || store.app.id !== c.id;
      store.app = c;
      // Los tokens de otra app no sirven con esta: hay que volver a vincular
      if (cambia) for (const d of Object.values(store.jugadores)) d.spotify = null;
      save();
      spot.clear();
      appEstado = "ok"; ultimoError = null;
    },
    adminView() {
      const c = app(), ids = new Set(players().map(j => j.id));
      const vinculados = Object.entries(store.jugadores).filter(([id, d]) => ids.has(id) && d.spotify).length;
      const puentes = [...puente.entries()].filter(([id, p]) => ids.has(id) && Date.now() - p.at < PUENTE_MS).length;
      return {
        configurado: Boolean(c), estado: appEstado, ultimoError,
        clientId: c ? c.id.slice(0, 4) + "…" + c.id.slice(-4) : null,
        vinculados, puentes
      };
    }
  };
};
