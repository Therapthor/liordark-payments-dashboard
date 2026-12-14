// Manguito Pro — «Diseños»: imágenes vectoriales (SVG) hechas por la IA.
// SEGURIDAD: el SVG de la IA NUNCA se inserta como HTML/DOM vivo. Se limpia con
// una lista de elementos permitidos (DOMParser, inerte) y se muestra SOLO como
// <img src="data:image/svg+xml;base64,…"> (dentro de un <img> no corre ningún
// script). El PNG se arma en el navegador con un canvas; nada pasa por el servidor.
(function () {
  "use strict";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const MAX_BYTES = 600 * 1024;
  const SVGNS = "http://www.w3.org/2000/svg";
  const OK_TAGS = new Set(("svg g defs path rect circle ellipse line polyline polygon text tspan textpath lineargradient radialgradient stop clippath mask pattern " +
    "filter fegaussianblur feoffset feblend fecolormatrix feflood fecomposite femerge femergenode fedropshadow femorphology feturbulence fecomponenttransfer fefuncr fefuncg fefuncb fefunca " +
    "symbol use title desc style image marker switch").split(" "));
  const SAFE_DATA_IMG = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;
  const cache = new Map();

  function b64(s) {
    const u = new TextEncoder().encode(s);
    let bin = "";
    for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function unb64(d) {
    const bin = atob(d), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(u);
  }
  // url(...) solo hacia un ancla interna (#id): nada externo.
  const badUrl = v => /url\(\s*(['"]?)\s*(?!#)/i.test(v) || /@import|expression\(|javascript:|vbscript:|behavior\s*:/i.test(v);

  /** SVG de la IA → { ok, svg (texto limpio), w, h, removed } */
  function sanitize(code) {
    const raw = String(code || "").trim();
    if (cache.has(raw)) return cache.get(raw);
    const res = run(raw);
    if (cache.size > 60) cache.clear();
    cache.set(raw, res);
    return res;
  }
  function run(raw) {
    if (!raw) return { ok: false, error: "El diseño está vacío." };
    if (raw.length > MAX_BYTES) return { ok: false, error: "El diseño es demasiado pesado." };
    if (/<!DOCTYPE|<!ENTITY/i.test(raw)) return { ok: false, error: "El diseño trae definiciones no permitidas." };
    let body = raw.replace(/^<\?xml[^>]*\?>\s*/i, "");
    if (!/^<svg[\s>]/i.test(body)) return { ok: false, error: "El diseño no empieza con <svg>." };
    if (!/<svg[^>]*\sxmlns\s*=/i.test(body.slice(0, 600))) body = body.replace(/^<svg/i, '<svg xmlns="' + SVGNS + '"');
    // Antes de analizar: fuera scripts y on…= (el análisis posterior los revisa de nuevo).
    body = body.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "").replace(/(<[a-z][^>]*?[\s"'\/])on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "$1");
    const doc = new DOMParser().parseFromString(body, "image/svg+xml");
    const root = doc.documentElement;
    if (!root || doc.getElementsByTagName("parsererror").length || root.localName !== "svg") return { ok: false, error: "El SVG tiene errores de formato." };
    let removed = 0;
    // Enlaces <a>: se quita el enlace y se conserva el dibujo (antes de limpiar, para que lo de dentro también se revise).
    for (let n = 0, as; n < 500 && (as = root.getElementsByTagNameNS(SVGNS, "a")).length; n++) { as[0].replaceWith(...as[0].childNodes); removed++; }
    (function walk(el) {
      for (const ch of [...el.children]) {
        const tag = ch.localName.toLowerCase();
        if (ch.namespaceURI !== SVGNS || !OK_TAGS.has(tag)) { ch.remove(); removed++; continue; }
        if (tag === "style" && badUrl(ch.textContent)) { ch.remove(); removed++; continue; }
        for (const a of [...ch.attributes]) {
          const nm = a.name.toLowerCase(), v = a.value.trim();
          if (nm.startsWith("on")) { ch.removeAttribute(a.name); removed++; continue; }
          if (nm === "href" || nm === "xlink:href") {
            const okRef = tag === "image" ? SAFE_DATA_IMG.test(v) : /^#[\w.:-]+$/.test(v);
            if (!okRef) { ch.removeAttribute(a.name); removed++; }
            continue;
          }
          if (nm === "xmlns" || nm.startsWith("xmlns:")) {
            if (v !== SVGNS && v !== "http://www.w3.org/1999/xlink") { ch.removeAttribute(a.name); removed++; }
            continue;
          }
          if (nm === "src" || nm === "srcdoc" || badUrl(v)) { ch.removeAttribute(a.name); removed++; }
        }
        walk(ch);
      }
    })(root);
    for (const a of [...root.attributes]) {
      const nm = a.name.toLowerCase();
      if (nm.startsWith("on") || badUrl(a.value)) root.removeAttribute(a.name);
    }
    // Tamaño: del viewBox; si falta, de width/height.
    let w = 0, h = 0;
    const vb = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) { w = vb[2]; h = vb[3]; }
    else {
      w = parseFloat(root.getAttribute("width")) || 0; h = parseFloat(root.getAttribute("height")) || 0;
      if (!(w > 0 && h > 0)) { w = 512; h = 512; }
      root.setAttribute("viewBox", "0 0 " + w + " " + h);
    }
    root.removeAttribute("width"); root.removeAttribute("height");
    const svg = new XMLSerializer().serializeToString(root);
    return { ok: true, svg, w, h, removed };
  }

  const uriOf = svg => "data:image/svg+xml;charset=utf-8;base64," + b64(svg);
  /** Para el visor: data: seguro (o null si no se pudo limpiar). */
  function safeUri(code) { const r = sanitize(code); return r.ok ? uriOf(r.svg) : null; }

  function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36).slice(0, 6); }

  const SIZES = [
    ["1024", "PNG 1024 px"], ["2048", "PNG 2048 px"],
    ["1080x1080", "Cuadrado 1080×1080"], ["1080x1920", "Historia 1080×1920"], ["1920x1080", "Banner 1920×1080"],
  ];

  /** Tarjeta de imagen para un bloque ```svg. closed=false mientras la IA sigue escribiendo. */
  function card(code, closed, name) {
    const nm = esc(name || "diseno-" + hash(String(code)));
    const src = '<details class="mg-svg-src"><summary>Ver código</summary><pre><code>' + esc(code) + "</code></pre></details>";
    if (!closed) return '<div class="mg-svg mg-svg-wait"><div class="mg-svg-stage"><span>🎨 Dibujando…</span></div></div>';
    const r = sanitize(code);
    if (!r.ok) return '<div class="mg-svg"><p class="mg-svg-err">No se pudo mostrar el diseño: ' + esc(r.error) + "</p>" + src + "</div>";
    return '<div class="mg-svg" data-name="' + nm + '">' +
      '<div class="mg-svg-stage"><img alt="Diseño creado por Manguito" decoding="async" src="' + uriOf(r.svg) + '"></div>' +
      '<div class="mg-svg-bar"><select data-svg-size aria-label="Tamaño del PNG">' + SIZES.map(s => '<option value="' + s[0] + '">' + s[1] + "</option>").join("") + "</select>" +
      '<button type="button" class="mg-svg-btn" data-svg-png>⬇ PNG</button>' +
      '<button type="button" class="mg-svg-btn" data-svg-dl>⬇ SVG</button></div>' +
      (r.removed ? '<p class="mg-svg-note">🔒 Se quitaron ' + r.removed + " elementos no permitidos.</p>" : "") + src + "</div>";
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name; a.rel = "noopener";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  /** Tamaño del lienzo y dónde cae el dibujo (se encuadra sin deformar, fondo transparente). */
  function plan(w, h, mode) {
    let cw, ch;
    const m = /^(\d+)x(\d+)$/.exec(mode);
    if (m) { cw = +m[1]; ch = +m[2]; }
    else { const L = +mode === 2048 ? 2048 : 1024, k = L / Math.max(w, h); cw = Math.max(1, Math.round(w * k)); ch = Math.max(1, Math.round(h * k)); }
    const k = Math.min(cw / w, ch / h), dw = w * k, dh = h * k;
    return { cw, ch, dx: (cw - dw) / 2, dy: (ch - dh) / 2, dw, dh };
  }

  /** svg (texto limpio) → Blob PNG. */
  function toPng(svg, w, h, mode) {
    const p = plan(w, h, mode);
    // Para rasterizar se le dan medidas al <svg> (en un <img> sin ellas el tamaño es incierto).
    const sized = svg.replace(/^<svg/, '<svg width="' + Math.round(p.dw) + '" height="' + Math.round(p.dh) + '"');
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = p.cw; c.height = p.ch;
          const g = c.getContext("2d");
          g.clearRect(0, 0, p.cw, p.ch);
          g.drawImage(img, p.dx, p.dy, p.dw, p.dh);
          c.toBlob(b => (b ? resolve(b) : reject(new Error("No se pudo crear el PNG"))), "image/png");
        } catch (e) { reject(e); }
      };
      img.onerror = () => reject(new Error("No se pudo dibujar el diseño"));
      img.src = uriOf(sized);
    });
  }

  function svgOfCard(box) {
    const im = box && box.querySelector(".mg-svg-stage img");
    const m = im && /^data:image\/svg\+xml;charset=utf-8;base64,(.+)$/.exec(im.getAttribute("src") || "");
    if (!m) return null;
    const svg = unb64(m[1]);
    const r = sanitize(svg); // por si acaso, vuelve a limpiar lo que se va a descargar
    return r.ok ? r : null;
  }

  /** Clics de las tarjetas. toast: función opcional para avisos. */
  function bind(toast) {
    document.addEventListener("click", async e => {
      const png = e.target.closest && e.target.closest("[data-svg-png]");
      const dl = e.target.closest && e.target.closest("[data-svg-dl]");
      if (!png && !dl) return;
      const box = (png || dl).closest(".mg-svg"), r = svgOfCard(box);
      if (!r) { if (toast) toast("No se pudo preparar el diseño."); return; }
      const name = (box.dataset.name || "diseno").replace(/[^\w-]+/g, "-");
      if (dl) { saveBlob(new Blob([r.svg], { type: "image/svg+xml" }), name + ".svg"); return; }
      const sel = box.querySelector("[data-svg-size]"), mode = sel ? sel.value : "1024";
      png.disabled = true;
      try { saveBlob(await toPng(r.svg, r.w, r.h, mode), name + "-" + mode + ".png"); }
      catch { if (toast) toast("No se pudo crear el PNG."); }
      png.disabled = false;
    });
  }

  window.MangoSVG = { sanitize, safeUri, card, bind, toPng, plan };
})();
