/*
 * Efectos de voz para los mensajes de SERF SHELLS. Todo se calcula en el navegador de quien graba:
 * recibe la voz (mono) y devuelve el audio final, que es el que se escucha antes de lanzar y el que se envía.
 */
window.Voz = (function () {
  /* ---------- Cambiar el tono sin cambiar la duración ---------- */

  // Alarga o acorta la voz sin cambiar el tono (WSOLA): solapa trozos de 40 ms y, para que no chirríe,
  // busca cerca de cada punto el trozo que mejor encaja con el anterior
  function stretch(x, factor, rate) {
    var hop = Math.round(rate * 0.02), size = hop * 2, range = Math.round(rate * 0.012);
    var out = new Float32Array(Math.ceil(x.length * factor) + size), prev = 0;
    for (var o = 0; o + size <= out.length; o += hop) {
      var target = Math.round(o / factor), pos = target;
      if (o) {
        var best = -Infinity;
        for (var d = -range; d <= range; d += 4) {
          var sum = 0, energy = 1e-6;
          for (var i = 0; i < hop; i += 4) {
            var v = x[target + d + i] || 0;
            sum += v * (x[prev + hop + i] || 0);
            energy += v * v;
          }
          var score = sum / Math.sqrt(energy);
          if (score > best) { best = score; pos = target + d; }
        }
      }
      for (var n = 0; n < size; n++) out[o + n] += (x[pos + n] || 0) * (0.5 - 0.5 * Math.cos(Math.PI * n / hop));
      prev = pos;
    }
    return out;
  }

  function pitch(x, factor, rate) {
    var long = stretch(x, factor, rate), out = new Float32Array(x.length);
    for (var i = 0; i < out.length; i++) {
      var p = i * factor, k = Math.floor(p), f = p - k;
      out[i] = (long[k] || 0) * (1 - f) + (long[k + 1] || 0) * f;
    }
    return out;
  }

  /* ---------- Piezas de los efectos ---------- */

  function filter(ctx, type, freq, q) {
    var f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    if (q) f.Q.value = q;
    return f;
  }
  function gain(ctx, value) { var g = ctx.createGain(); g.gain.value = value; return g; }
  // Oscilador que mueve un parámetro: vibrato, trémolo, modulación en anillo…
  function wobble(ctx, freq, depth, param, type) {
    var o = ctx.createOscillator(), g = gain(ctx, depth);
    o.type = type || "sine";
    o.frequency.value = freq;
    o.connect(g); g.connect(param);
    o.start();
  }
  function ring(ctx, freq, type) { var g = gain(ctx, 0); wobble(ctx, freq, 1, g.gain, type); return g; }
  function vibrato(ctx, freq, depth) {
    var d = ctx.createDelay(0.1);
    d.delayTime.value = 0.02;
    wobble(ctx, freq, depth, d.delayTime);
    return d;
  }
  function echo(ctx, input, output, time, feedback, wet) {
    var d = ctx.createDelay(1), fb = gain(ctx, feedback), soft = filter(ctx, "lowpass", 2600), w = gain(ctx, wet);
    d.delayTime.value = time;
    input.connect(d); d.connect(soft); soft.connect(fb); fb.connect(d); soft.connect(w); w.connect(output);
  }
  function chain() {
    for (var i = 0; i < arguments.length - 1; i++) arguments[i].connect(arguments[i + 1]);
  }

  /* ---------- Efectos ---------- */

  // antes: cambia las muestras · conecta: pasa la voz por filtros · cola: segundos de más (para los ecos)
  var EFFECTS = [
    { id: "normal", nombre: "Normal" },
    { id: "ardilla", nombre: "Ardilla", antes: function (x, r) { return pitch(x, 1.7, r); } },
    { id: "gigante", nombre: "Gigante", antes: function (x, r) { return pitch(x, 0.62, r); } },
    { id: "robot", nombre: "Robot", conecta: function (ctx, src, out) {
      var mix = gain(ctx, 1);
      chain(src, ring(ctx, 55, "square"), mix, filter(ctx, "highpass", 180), out);
      chain(src, gain(ctx, 0.25), mix);
      echo(ctx, mix, out, 0.012, 0.6, 0.5); // eco muy corto: timbre metálico
    } },
    { id: "alien", nombre: "Alien", antes: function (x, r) { return pitch(x, 1.3, r); }, conecta: function (ctx, src, out) {
      var v = vibrato(ctx, 7, 0.004);
      chain(src, v, ring(ctx, 130), out);
      chain(v, gain(ctx, 0.5), out);
    } },
    { id: "fantasma", nombre: "Fantasma", cola: 1.2, antes: function (x, r) { return pitch(x, 1.15, r); }, conecta: function (ctx, src, out) {
      var t = gain(ctx, 0.65);
      wobble(ctx, 5, 0.35, t.gain);
      chain(src, vibrato(ctx, 4.5, 0.005), filter(ctx, "highpass", 300), t, out);
      echo(ctx, t, out, 0.17, 0.55, 0.6);
      echo(ctx, t, out, 0.27, 0.5, 0.5);
    } },
    { id: "megafono", nombre: "Megáfono", conecta: function (ctx, src, out) {
      var dist = ctx.createWaveShaper(), curve = new Float32Array(1024);
      for (var i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / 511.5 - 1) * 12);
      dist.curve = curve;
      chain(src, filter(ctx, "highpass", 600, 1.2), gain(ctx, 2), dist, filter(ctx, "lowpass", 3000, 1.5), filter(ctx, "highpass", 500), out);
    } },
    { id: "cueva", nombre: "Cueva", cola: 1.8, conecta: function (ctx, src, out) {
      chain(src, gain(ctx, 0.7), out);
      echo(ctx, src, out, 0.31, 0.6, 1);
      echo(ctx, src, out, 0.19, 0.55, 0.8);
      echo(ctx, src, out, 0.07, 0.5, 0.5);
    } },
    { id: "agua", nombre: "Bajo el agua", conecta: function (ctx, src, out) {
      var f = filter(ctx, "lowpass", 650, 6);
      wobble(ctx, 2.3, 280, f.frequency);
      chain(src, vibrato(ctx, 3, 0.006), f, out);
    } },
    { id: "reves", nombre: "Al revés", antes: function (x) { return Float32Array.from(x).reverse(); } }
  ];

  function level(x) {
    var sum = 0, peak = 0;
    for (var i = 0; i < x.length; i++) {
      sum += x[i] * x[i];
      peak = Math.max(peak, Math.abs(x[i]));
    }
    return { rms: Math.sqrt(sum / Math.max(1, x.length)), peak: peak };
  }

  // Suaviza solo los picos, para poder subir el volumen sin saturar
  function limit(v) {
    var a = Math.abs(v), knee = 0.6, top = 0.97;
    return a <= knee ? v : Math.sign(v) * (knee + (top - knee) * Math.tanh((a - knee) / (top - knee)));
  }

  // Deja el efecto a un volumen parecido al de la voz original y evita el chasquido del final
  function finish(x, original, rate) {
    var a = level(original), b = level(x);
    // Si la voz se oye y el resultado no, algo ha fallado en este navegador: mejor avisar que enviar un audio mudo
    if (a.rms > 1e-3 && !(b.rms > a.rms * 0.01)) throw new Error("El efecto ha salido mudo");
    var g = b.rms > 1e-5 ? a.rms / b.rms * Math.sqrt(original.length / x.length) : 1;
    var fade = Math.min(x.length, Math.round(rate * 0.02));
    for (var i = 0; i < x.length; i++) x[i] = limit(x[i] * g) * Math.min(1, (x.length - 1 - i) / fade);
    return x;
  }

  function apply(voice, rate, id, maxSeconds) {
    var fx = EFFECTS.filter(function (e) { return e.id === id; })[0] || EFFECTS[0];
    if (!fx.antes && !fx.conecta) return Promise.resolve(voice);
    // Un respiro antes de calcular, para que la página pueda enseñar que está trabajando
    return new Promise(function (resolve) { setTimeout(resolve, 30); }).then(function () {
      var x = fx.antes ? fx.antes(voice, rate) : voice;
      if (!fx.conecta) return x;
      var total = Math.min(voice.length + Math.round((fx.cola || 0) * rate), Math.floor(maxSeconds * rate));
      var ctx = new OfflineAudioContext(1, total, rate), src = ctx.createBufferSource();
      // La voz se copia ANTES de asignar el buffer: Firefox se queda con lo que haya en ese momento, y si está
      // vacío el efecto sale mudo (Chromium lo acepta en cualquier orden)
      var buffer = ctx.createBuffer(1, x.length, rate);
      buffer.getChannelData(0).set(x);
      src.buffer = buffer;
      fx.conecta(ctx, src, ctx.destination);
      src.start();
      return ctx.startRendering().then(function (b) { return b.getChannelData(0); });
    }).then(function (x) { return finish(x, voice, rate); });
  }

  return {
    efectos: EFFECTS.map(function (e) { return { id: e.id, nombre: e.nombre }; }),
    aplicar: apply
  };
})();
