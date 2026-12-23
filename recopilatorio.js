/*
 * Recopilatorio diario: un vídeo con los mejores clips de cada día, para descargarlo desde el panel de admin.
 *
 * El vídeo lo monta cada noche ../RevisionClips/recopilatorio.py en el ordenador del admin y lo sube aquí
 * (POST /api/recopilatorios/subir), firmado con RECOPILATORIO_SECRET. Solo se descarga con la sesión de admin,
 * menos los días de PUBLICADOS, que además se ven en la portada mientras sigan guardados.
 *
 * El volumen de Railway es pequeño y en él vive también torneo.json: si se llenara, el torneo dejaría de guardarse.
 * Por eso solo se quedan los últimos GUARDAR vídeos, y no se acepta uno que deje menos de RESERVA libre.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const PUBLICADOS = ["2026-12-22"]; // quítalo de aquí si la portada pasa a llevarlo desde YouTube
const GUARDAR = 2;
const MAX_BYTES = 145e6;
const RESERVA = 60e6;
const TOLERANCIA_S = 300;
const DIA = /^\d{4}-\d{2}-\d{2}$/;

module.exports = function createRecopilatorio({ dataDir, send }) {
  const DIR = path.join(dataDir, "recopilatorios");
  const SECRET = (process.env.RECOPILATORIO_SECRET || "").trim();
  const CONFIGURADO = SECRET.length >= 32;
  if (SECRET && !CONFIGURADO) console.warn("AVISO: RECOPILATORIO_SECRET tiene menos de 32 caracteres; no se aceptarán recopilatorios.");
  let subiendo = false;

  const video = dia => path.join(DIR, dia + ".mp4");
  const ficha = dia => path.join(DIR, dia + ".json");
  const fallo = (status, msg) => Object.assign(new Error(msg), { status });

  // Del más nuevo al más viejo. Un vídeo sin ficha (o al revés) no cuenta
  function lista() {
    let files;
    try { files = fs.readdirSync(DIR); } catch { return []; }
    return files.filter(f => f.endsWith(".json") && DIA.test(f.slice(0, -5))).map(f => {
      const dia = f.slice(0, -5);
      try { return Object.assign(JSON.parse(fs.readFileSync(ficha(dia), "utf8")), { dia, bytes: fs.statSync(video(dia)).size }); }
      catch { return null; }
    }).filter(Boolean).sort((a, b) => (a.dia < b.dia ? 1 : -1));
  }

  function borrar(dia) {
    fs.rmSync(ficha(dia), { force: true });
    fs.rmSync(video(dia), { force: true });
  }

  function firmaValida(ts, datos, sig) {
    const t = Number(ts);
    if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > TOLERANCIA_S) return false;
    const buena = Buffer.from("sha256=" + crypto.createHmac("sha256", SECRET).update(ts + "." + datos).digest("hex"));
    const dada = Buffer.from(String(sig || ""));
    return dada.length === buena.length && crypto.timingSafeEqual(dada, buena);
  }

  // La ficha va en una cabecera (JSON en base64) y es lo que se firma; lleva el tamaño y el SHA-256 del vídeo,
  // así que la firma también cubre el cuerpo sin tener que guardarlo en memoria
  async function subir(req, res) {
    if (!CONFIGURADO) throw fallo(503, "Falta RECOPILATORIO_SECRET");
    const cabecera = String(req.headers["x-downq-recopilatorio"] || "");
    if (!firmaValida(req.headers["x-downq-timestamp"], cabecera, req.headers["x-downq-signature"])) throw fallo(401, "Firma no válida");
    let d;
    try { d = JSON.parse(Buffer.from(cabecera, "base64").toString("utf8")); } catch { throw fallo(400, "Ficha no válida"); }
    if (!d || !DIA.test(String(d.dia)) || !/^[0-9a-f]{64}$/.test(String(d.sha256)) || !Number.isInteger(d.bytes) || d.bytes < 1) throw fallo(400, "Ficha no válida");
    if (d.bytes > MAX_BYTES) throw fallo(413, "El vídeo es demasiado grande");
    if (subiendo) throw fallo(409, "Ya se está subiendo un recopilatorio");
    subiendo = true;
    const tmp = path.join(DIR, "subida.tmp");
    try {
      fs.mkdirSync(DIR, { recursive: true });
      // Antes de recibirlo se hace sitio, dejando los GUARDAR - 1 más nuevos
      lista().filter(v => v.dia !== d.dia).slice(GUARDAR - 1).forEach(v => borrar(v.dia));
      const disco = fs.statfsSync(DIR);
      const falta = d.bytes + RESERVA - disco.bavail * disco.bsize;
      // Si es una versión nueva de un día ya subido y no caben las dos, la vieja deja su sitio
      const vieja = lista().find(v => v.dia === d.dia);
      if (falta > (vieja ? vieja.bytes : 0)) throw fallo(507, "No queda sitio en el volumen para el vídeo");
      if (falta > 0) borrar(d.dia);

      const hash = crypto.createHash("sha256");
      let bytes = 0;
      await pipeline(req, new Transform({
        transform(trozo, _enc, sigue) {
          bytes += trozo.length;
          if (bytes > d.bytes) return sigue(fallo(413, "Llegan más datos de los anunciados"));
          hash.update(trozo);
          sigue(null, trozo);
        }
      }), fs.createWriteStream(tmp));
      if (bytes !== d.bytes || hash.digest("hex") !== d.sha256) throw fallo(400, "El vídeo ha llegado incompleto");

      const texto = (v, max) => String(v == null ? "" : v).slice(0, max);
      fs.renameSync(tmp, video(d.dia));
      fs.writeFileSync(ficha(d.dia), JSON.stringify({
        creado: new Date().toISOString(),
        segundos: Math.round(Number(d.segundos) || 0),
        revisados: Math.round(Number(d.revisados) || 0),
        clips: (Array.isArray(d.clips) ? d.clips : []).slice(0, 30).map(c => ({
          streamer: texto(c.streamer, 40), titulo: texto(c.titulo, 80), nota: Number(c.nota) || 0, motivo: texto(c.motivo, 200)
        }))
      }));
      console.log("Recopilatorio del " + d.dia + " recibido (" + Math.round(bytes / 1e6) + " MB)");
      send(res, 201, { ok: true });
    } finally {
      subiendo = false;
      fs.rmSync(tmp, { force: true });
    }
  }

  const publicos = () => lista().map(v => v.dia).filter(d => PUBLICADOS.includes(d));
  function ver(req, res, dia) {
    if (!publicos().includes(dia)) return send(res, 404, { error: "Ese vídeo no está en la web" });
    return enviar(req, res, dia, { "Cache-Control": "public, max-age=3600" });
  }
  const descargar = (req, res, dia) => enviar(req, res, dia, {
    "Cache-Control": "private, no-store", "Content-Disposition": 'attachment; filename="downqchallenge-mejores-clips-' + dia + '.mp4"'
  });

  // Con Range, para que se pueda saltar en el vídeo o reanudar una descarga cortada
  function enviar(req, res, dia, extra) {
    let bytes;
    try { if (!DIA.test(dia)) throw 0; bytes = fs.statSync(video(dia)).size; }
    catch { return send(res, 404, { error: "Ese recopilatorio ya no está en la web" }); }
    const cab = Object.assign({ "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff" }, extra);
    let desde = 0, hasta = bytes - 1, status = 200;
    const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    if (r) {
      desde = Number(r[1]);
      if (r[2]) hasta = Math.min(hasta, Number(r[2]));
      if (desde > hasta) return send(res, 416, { error: "Rango no válido" }, { "Content-Range": "bytes */" + bytes });
      status = 206;
      cab["Content-Range"] = "bytes " + desde + "-" + hasta + "/" + bytes;
    }
    cab["Content-Length"] = hasta - desde + 1;
    res.writeHead(status, cab);
    if (req.method === "HEAD") return res.end();
    return pipeline(fs.createReadStream(video(dia), { start: desde, end: hasta }), res).catch(() => {}); // descarga cancelada
  }

  return { subir, descargar, ver, publicos, adminView: () => ({ configurado: CONFIGURADO, guardar: GUARDAR, videos: lista() }) };
};
