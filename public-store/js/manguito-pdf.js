// ─────────────────────────────────────────────────────────────
// Manguito Pro — lectura de PDF en el navegador (Mozilla pdf.js).
//
// El servidor nunca abre archivos de clientes: aquí, en el navegador, el PDF
// se convierte en TEXTO (página por página) y, solo de las páginas escaneadas
// o con imágenes, en unas pocas capturas JPG pequeñas. Lo que se sube es ese
// texto + las capturas (el servidor describe cada captura en pocas palabras);
// el PDF original no se sube. Si algo falla (PDF dañado, con contraseña, la
// librería no carga), MangoPdf.read lanza y quien lo llama sube el PDF tal cual.
//
// pdf.js se descarga recién cuando se adjunta un PDF, desde nuestro propio
// dominio (CSP estricta: nada de CDN, sin eval; sin 'wasm-unsafe-eval' los
// decodificadores van en su versión JS).
// ─────────────────────────────────────────────────────────────
(function () {
  "use strict";

  const BASE = "/js/vendor/pdfjs/";
  const MAX_TEXT_CHARS = 800000;          // igual que los demás documentos
  const NOTES_ROOM = 1500;                // lugar reservado para las notas del final
  const MAX_PAGE_SHOTS = 8;               // capturas de páginas con imágenes
  const MAX_PAGE_SHOTS_SCANNED = 12;      // si el PDF es sobre todo escaneado
  const SHOT_SIDE = 1280;                 // lado largo de cada captura
  const SHOT_MAX_BYTES = 250 * 1024;
  const FEW_CHARS = 200;                  // menos letras que esto: página escaneada o casi solo imagen
  const BIG_IMAGE_PIXELS = 250000;        // imagen «grande» (≈ 500×500)
  const MANY_PATHS = 600;                 // página con mucho dibujo vectorial (gráficos)
  const LOOK_PAGES = 600;                 // más allá de esta página solo se lee el texto (no se buscan imágenes)
  const BY_PARTS_BYTES = 20 * 1024 * 1024; // PDF pesado: se lee del disco por pedazos, no entero de una vez
  const V = "?v=l57284";                  // cambia al actualizar pdf.js (si no, el navegador usa el guardado)

  let libPromise = null;
  function loadLib() {
    if (!libPromise) {
      libPromise = import(BASE + "pdf.min.mjs" + V).then(lib => {
        lib.GlobalWorkerOptions.workerSrc = BASE + "pdf.worker.min.mjs" + V;
        return lib;
      }).catch(err => { libPromise = null; throw Object.assign(new Error("lector"), { reader: true, cause: err }); });
    }
    return libPromise;
  }

  const tick = () => new Promise(r => setTimeout(r, 0)); // deja respirar al celular entre páginas

  /** Texto de una página en orden de lectura (saltos de línea y espacios razonables). */
  async function pageText(page) {
    const tc = await page.getTextContent({ includeMarkedContent: false });
    let out = "", prev = null;
    for (const it of tc.items) {
      if (typeof it.str !== "string") continue;
      const tr = it.transform || [1, 0, 0, 1, 0, 0];
      const size = Math.abs(tr[3]) || Math.abs(it.height) || 10;
      if (prev) {
        const sameLine = Math.abs(tr[5] - prev.y) < size * 0.5;
        if (!sameLine && !/\n$/.test(out)) out += "\n";
        else if (sameLine && tr[4] - prev.end > size * 0.15 && !/\s$/.test(out) && !/^\s/.test(it.str)) out += " ";
      }
      out += it.str;
      if (it.hasEOL && !/\n$/.test(out)) out += "\n";
      prev = { y: tr[5], end: tr[4] + (it.width || 0) };
    }
    return out.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /** Imágenes grandes y dibujo vectorial de la página (para saber si hay que «verla»). */
  async function pageGraphics(page, OPS) {
    const list = await page.getOperatorList();
    const images = []; let paths = 0;
    const imgOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintJpegXObject, OPS.paintImageMaskXObject].filter(x => x !== undefined));
    for (let i = 0; i < list.fnArray.length; i++) {
      const fn = list.fnArray[i];
      if (fn === OPS.constructPath) paths++;
      else if (imgOps.has(fn)) {
        const a = list.argsArray[i] || [];
        let w = 0, h = 0, key = null;
        if (typeof a[0] === "string") { key = a[0]; w = Number(a[1]) || 0; h = Number(a[2]) || 0; }
        else if (a[0] && typeof a[0] === "object") { w = Number(a[0].width) || 0; h = Number(a[0].height) || 0; }
        if (w * h >= BIG_IMAGE_PIXELS) images.push({ key, px: w * h });
      }
    }
    return { images, paths };
  }

  const toBlob = (canvas, q) => new Promise(r => canvas.toBlob(r, "image/jpeg", q));

  /** Dibuja la página y la guarda como JPG chico (≤ ~250 KB). */
  async function renderShot(page) {
    const base = page.getViewport({ scale: 1 });
    let scale = Math.min(3, SHOT_SIDE / Math.max(base.width, base.height));
    for (let attempt = 0; attempt < 3; attempt++) {
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width)); canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
      let blob = null;
      for (const q of [0.6, 0.5, 0.4, 0.3]) {
        blob = await toBlob(canvas, q);
        if (blob && blob.size <= SHOT_MAX_BYTES) break;
      }
      canvas.width = canvas.height = 1; // suelta la memoria
      if (blob && blob.size <= SHOT_MAX_BYTES) return blob;
      scale *= 0.75;
    }
    return null;
  }

  /**
   * Lee un PDF. Devuelve { text, shots: [{ n, blob }], pages, note } o lanza
   * (el llamador vuelve a subir el PDF tal cual).
   * onProgress({ phase: "text" | "shots", page, total }).
   */
  async function read(file, onProgress) {
    const say = (phase, page, total) => { try { if (onProgress) onProgress({ phase, page, total }); } catch { /* solo avisos */ } };
    const lib = await loadLib();
    let task = null, source;
    if (file.size > BY_PARTS_BYTES) {
      const range = new lib.PDFDataRangeTransport(file.size, null);
      range.requestDataRange = (begin, end) => {
        file.slice(begin, end).arrayBuffer()
          .then(b => range.onDataRange(begin, new Uint8Array(b)))
          .catch(() => { try { task.destroy(); } catch { /* ya cerrado */ } }); // el archivo se movió o se borró
      };
      source = { range, disableAutoFetch: true, disableStream: true, rangeChunkSize: 512 * 1024 };
    } else source = { data: new Uint8Array(await file.arrayBuffer()) };
    task = lib.getDocument({
      ...source, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, enableXfa: false,
      wasmUrl: BASE + "wasm/", verbosity: 0,
    });
    let doc;
    try { doc = await task.promise; } catch (err) { try { task.destroy(); } catch { /* ya cerrado */ } throw err; }
    try {
      const total = doc.numPages;
      const name = (file.name || "documento.pdf").replace(/[«»]/g, "");
      const chunks = [`PDF «${name}» — ${total} página${total === 1 ? "" : "s"}.`];
      const room = MAX_TEXT_CHARS - NOTES_ROOM;
      let used = chunks[0].length;
      let truncated = false, cutAt = 0, textPages = 0;
      const infos = []; // por página: { n, chars, g }
      for (let n = 1; n <= total; n++) {
        if (truncated && n > LOOK_PAGES) break; // ya no cabe más texto
        say("text", n, total);
        const page = await doc.getPage(n);
        let t = "", g = { images: [], paths: 0 };
        try { t = await pageText(page); } catch { t = ""; }
        if (n <= LOOK_PAGES) try { g = await pageGraphics(page, lib.OPS); } catch { /* sin datos de imágenes */ }
        if (!truncated) {
          const piece = `\n\n--- Página ${n} ---\n` + t;
          if (used + piece.length > room) { chunks.push(piece.slice(0, Math.max(0, room - used))); used = room; truncated = true; cutAt = n; }
          else { chunks.push(piece); used += piece.length; }
        }
        if (t) textPages++;
        if (n <= LOOK_PAGES) infos.push({ n, chars: t.length, g });
        page.cleanup();
        await tick();
      }

      // ¿Qué páginas hay que «ver»? Escaneadas (casi sin letras), con imágenes grandes
      // (menos las que se repiten en casi todas: logos y fondos) o con muchos gráficos.
      const seen = new Map();
      for (const p of infos) for (const k of new Set(p.g.images.map(i => i.key).filter(Boolean))) seen.set(k, (seen.get(k) || 0) + 1);
      const decorative = k => seen.get(k) >= 4 && seen.get(k) > infos.length * 0.4;
      const cands = [];
      for (const p of infos) {
        const px = p.g.images.filter(i => !i.key || !decorative(i.key)).reduce((s, i) => s + i.px, 0);
        const blank = p.chars < FEW_CHARS;
        const vector = p.g.paths >= MANY_PATHS;
        if (blank || px > 0 || vector) cands.push({ n: p.n, score: (blank ? 1e12 : 0) + px + (vector ? 1e5 : 0), blank });
      }
      const scanned = infos.length > 0 && cands.filter(c => c.blank).length >= infos.length * 0.6;
      const cap = scanned ? MAX_PAGE_SHOTS_SCANNED : MAX_PAGE_SHOTS;
      const chosen = [...cands].sort((a, b) => b.score - a.score).slice(0, cap).sort((a, b) => a.n - b.n);
      const shots = [];
      for (let i = 0; i < chosen.length; i++) {
        say("shots", i + 1, chosen.length);
        try {
          const page = await doc.getPage(chosen[i].n);
          const blob = await renderShot(page);
          page.cleanup();
          if (blob) shots.push({ n: chosen[i].n, blob });
        } catch { /* esa página no se pudo dibujar: se sigue con las demás */ }
        await tick();
      }

      const shotSet = new Set(shots.map(s => s.n));
      const missed = cands.filter(c => !shotSet.has(c.n)).map(c => c.n);
      const notes = [];
      if (shots.length) notes.push(`Las páginas ${shots.map(s => s.n).join(", ")} tienen imágenes o poco texto: van descritas aparte.`);
      if (missed.length) notes.push(`Las páginas ${missed.slice(0, 30).join(", ")}${missed.length > 30 ? "…" : ""} también tienen imágenes o poco texto, pero no se revisaron (máximo de ${cap} páginas con imágenes).`);
      if (truncated) notes.push(`El texto del PDF es muy largo: se incluye solo hasta la página ${cutAt} de ${total}.`);
      else if (total > LOOK_PAGES) notes.push(`Desde la página ${LOOK_PAGES + 1} solo se leyó el texto, no las imágenes.`);
      const text = chunks.join("") + (notes.length ? "\n\n[" + notes.join(" ") + "]" : "");
      if (textPages === 0 && !shots.length) throw new Error("PDF sin contenido legible");
      let note = "";
      if (truncated) note = `Es muy largo: Manguito leerá hasta la página ${cutAt} de ${total}.`;
      else if (missed.length) note = `Solo se pudieron revisar ${shots.length} páginas con imágenes.`;
      return { text, shots, pages: total, note };
    } finally {
      try { await doc.destroy(); } catch { /* ya cerrado */ }
    }
  }

  window.MangoPdf = { read, STALL_MS: 90000 };
})();
