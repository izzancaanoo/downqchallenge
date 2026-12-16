/*
 * DownQMusic en la web: widget de OBS «Qué suena» (obs-musica.html) con la canción de Spotify o YouTube Music.
 *
 * No se vincula ninguna cuenta: lo manda el DownQ Client del jugador, que lee Spotify o YouTube Music del control
 * multimedia de Windows y avisa (POST /api/musica/estado) con la clave personal de SERF SHELLS que ya tiene.
 * Todo va en memoria: si nadie avisa en 20 s, el widget se esconde.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PUENTE_MS = 20e3;     // un puente que lleva 20 s sin avisar se da por cerrado
const ART_MAX = 400 * 1024; // portada subida por el puente (base64)
const TXT = 300;

module.exports = function createMusica({ dataDir, getPlayers, send, readBody }) {
  const FILE = path.join(dataDir, "musica.json");
  const fail = (status, msg) => Object.assign(new Error(msg), { status });

  const puente = new Map(); // jugadorId -> { track, at, origen, art: { buf, type, hash } }
  // musica.json era de versiones anteriores (claves de música y tokens de Spotify): ya no se usa
  try { fs.rmSync(FILE, { force: true }); } catch { /* sin permiso: da igual */ }

  const players = () => getPlayers();
  const bearer = req => (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  const isKey = k => typeof k === "string" && k.length >= 32;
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
  // El DownQ Client avisa con la clave personal de SERF SHELLS
  function byClientKey(k) {
    return isKey(k) ? players().find(x => x.claveJugador === k) || null : null;
  }

  /* ------------------------------------------------------ qué suena */

  // Posición interpolada al momento actual
  function actual(j) {
    const p = puente.get(j.id);
    if (!p || !p.track || Date.now() - p.at >= PUENTE_MS) return null;
    const t = p.track;
    let pos = t.position + (t.status === "Playing" ? (Date.now() - p.at) / 1000 : 0);
    if (t.length) pos = Math.min(pos, t.length);
    return Object.assign({}, t, { position: pos });
  }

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
    const j = byClientKey(bearer(req));
    if (!j) throw fail(401, "Clave no válida. Entra otra vez en el DownQ Client con tu enlace de SERF SHELLS.");
    const body = await readBody(req, ART_MAX + 16 * 1024);
    const prev = puente.get(j.id) || {};
    if (prev.at && Date.now() - prev.at < 400) return send(res, 429, { error: "Demasiado seguido" });
    const t = body.title === undefined && body.track !== undefined ? (body.track ? cleanPush(body.track) : null) : cleanPush(body);
    const p = { track: t, at: Date.now(), origen: txt(body.origen).slice(0, 40) || "puente", art: prev.art };
    // Portada subida (el cliente la tiene en local): se sirve desde aquí
    if (t && typeof body.artData === "string" && body.artData) {
      const m = body.artData.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
      if (m && m[2].length <= ART_MAX) {
        const buf = Buffer.from(m[2], "base64");
        p.art = { buf, type: m[1], hash: crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12) };
      }
    }
    // artLocal: la canción tiene la portada que se subió antes (solo se manda cuando cambia)
    if (t && !t.artUrl && (body.artLocal || body.artData) && p.art) t.artUrl = "local";
    puente.set(j.id, p);
    return send(res, 200, { ok: true });
  }

  /* ------------------------------------------------------------- rutas */

  function playerView(j) {
    const p = puente.get(j.id);
    return {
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

    // DownQ Client
    if (route === "POST estado") return push(req, res);

    // Página Widgets OBS (con el enlace personal)
    if (route === "GET yo") return send(res, 200, playerView(byPlayerKey(req)));
    throw fail(404, "No encontrado");
  }

  return { handlePublic };
};
