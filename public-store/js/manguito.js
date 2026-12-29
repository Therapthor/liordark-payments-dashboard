// Manguito Pro — chat con IA de liordark.com.
// Habla con /api/store/ai (ver src/routes/manguito.routes.ts). El modelo lo
// elige el servidor; aquí se escribe, se suben imágenes (achicadas para
// gastar menos), se muestra la respuesta a medida que llega, el saldo
// (solo créditos), los paquetes para comprar y los links para
// compartir. Todo texto pasa por MangoMD (escapado) antes de mostrarse.
(function () {
  "use strict";

  const API = "/api/store/ai";
  const MAX_IMAGES = 10;
  const MAX_DOCS = 10;
  const CHUNK = 900 * 1024;            // el servidor web deja pasar ~1 MB por pedido: lo grande va en partes
  const IMG_MAX_SIDE = 1568;          // más grande no mejora y gasta más tokens
  const UPLOAD_MAX_BYTES = 900 * 1024; // el servidor web acepta hasta ~1 MB por pedido
  const IMG_TARGET_BYTES = 350 * 1024; // cada foto pesa poco: la dirección de la clave de la API puede rechazar pedidos de ~1 MB
  const POLL_MS = 4000;
  const POLL_MAX_MS = 15 * 60 * 1000;

  const { md, esc } = window.MangoMD;
  const $ = id => document.getElementById(id);
  const state = {
    convId: null,
    conversations: [],
    streaming: false,
    run: null,        // respuesta que se está escribiendo en este chat
    pending: [],      // { key, url (vista previa), id (subida), loading }
    authed: false,
    allowed: false,
    store: null,      // paquetes de créditos a la venta
    meter: null,      // saldo del cliente
    view: "chat",
    keyUser: null,    // cliente de un mayorista (entró con key): no compra aquí
    mode: "chat",     // «chat» o «code» (Manguito Code)
  };

  // ── Utilidades ──
  let toastTimer = null;
  function toast(msg) {
    const el = $("mg-toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  async function copyText(text, msg) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); } catch { /* nada */ }
      ta.remove();
    }
    toast(msg || "✓ Copiado");
  }

  async function api(path, opts) {
    const res = await fetch((path.startsWith("/api/") ? "" : API) + path, { credentials: "include", cache: "no-store", ...(opts || {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.message || "Algo falló. Intenta de nuevo."); e.status = res.status; e.data = data; throw e; }
    return data;
  }
  const jsonBody = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  const usd = n => "S/ " + (Number(n) || 0).toFixed(2);
  const soles = n => "S/ " + (Number(n) % 1 ? Number(n).toFixed(2) : String(Number(n)));
  const hhmm = ms => new Date(ms).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" });
  const dayLabel = ms => new Date(ms).toLocaleDateString("es-PE", { day: "numeric", month: "short" });
  const dayTime = ms => dayLabel(ms) + ", " + hhmm(ms);
  const sqlDate = s => new Date(String(s || "").replace(" ", "T") + "Z").getTime();
  const pct = (used, limit) => limit > 0 ? Math.max(0, Math.min(100, Math.round(used / limit * 100))) : 100;

  // Anchos de las barras (la política de la página no deja estilos en el HTML).
  function applyWidths(root) { root.querySelectorAll("[data-w]").forEach(i => { i.style.width = i.dataset.w + "%"; }); }

  // ── Ventana genérica ──
  let modalOnClose = null;
  let closingTimer = null;
  function openModal(html, onClose) {
    if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); }
    // Cuerpo nuevo cada vez: así no quedan escuchas de la ventana anterior.
    $("mg-modal").querySelector(".mg-modal-card").classList.remove("pi-card");
    const old = $("mg-modal-body");
    const body = old.cloneNode(false);
    old.replaceWith(body);
    body.innerHTML = html;
    clearTimeout(closingTimer);
    $("mg-modal").classList.remove("closing");
    $("mg-modal").hidden = false;
    modalOnClose = onClose || null;
    return body;
  }
  function closeModal() {
    const m = $("mg-modal");
    if (m.hidden || m.classList.contains("closing")) return;
    if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); }
    // Salida suave antes de ocultar.
    m.classList.add("closing");
    clearTimeout(closingTimer);
    closingTimer = setTimeout(() => {
      m.classList.remove("closing");
      m.hidden = true;
      $("mg-modal-body").innerHTML = "";
    }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200);
  }
  $("mg-modal-x").addEventListener("click", closeModal);
  $("mg-modal").addEventListener("click", e => { if (e.target.id === "mg-modal") closeModal(); });
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape") return;
    if (!$("mg-modal").hidden) closeModal();
    else if (!$("mg-menu").hidden) toggleMenu(false);
  });

  // ── Mensajes ──
  const IC = {
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H4v-9zM7 11l4-8a2.5 2.5 0 0 1 2.5 2.5V9H19a2 2 0 0 1 2 2.4l-1.3 7A2 2 0 0 1 17.7 20H7"/></svg>',
    again: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/></svg>',
    pen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  };

  // ── Animación mientras carga la respuesta: tres manguitos que se turnan
  //    (uno escribe, otro tira latigazos para apurar, otro carga la barra).
  //    Solo SVG con clases: los movimientos están en manguito.css.
  function mangoSvg(extra) {
    return '<path class="mgl-leaf" d="M33 12c5-7 14-8 19-4-4 6-12 8-19 4z" fill="#3E9B5C"/>' +
      '<path d="M32 12c-14 0-24 12-24 26 0 13 10 21 22 21 14 0 26-10 26-24C56 22 46 12 32 12z" fill="url(#mgl-grad)"/>' +
      '<circle cx="19" cy="41" r="3" fill="#F0712A" opacity=".45"/><circle cx="45" cy="41" r="3" fill="#F0712A" opacity=".45"/>' +
      (extra || '<g class="mgl-eyes"><circle cx="25" cy="34" r="3.3" fill="#2B1B0E"/><circle cx="39" cy="34" r="3.3" fill="#2B1B0E"/>' +
        '<circle cx="26.2" cy="32.8" r="1.1" fill="#fff"/><circle cx="40.2" cy="32.8" r="1.1" fill="#fff"/></g>') +
      '<path d="M28 42c2 2.6 6 2.6 8 0" stroke="#2B1B0E" stroke-width="2" fill="none" stroke-linecap="round"/>';
  }
  function loaderHtml() {
    const grad = '<defs><linearGradient id="mgl-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFE08A"/>' +
      '<stop offset=".5" stop-color="#FFB21A"/><stop offset="1" stop-color="#F07B1F"/></linearGradient></defs>';
    const shades = '<g><rect x="18" y="29" width="13" height="8" rx="3" fill="#2B1B0E"/><rect x="33" y="29" width="13" height="8" rx="3" fill="#2B1B0E"/>' +
      '<path d="M31 32h2" stroke="#2B1B0E" stroke-width="2"/><path d="M21 31l3 0" stroke="#fff" stroke-width="1.2" opacity=".6"/></g>';
    return '<div class="mgl" role="status" aria-label="Manguito está preparando tu respuesta">' +
      '<div class="mgl-stage">' +
        // 1) escribiendo
        '<svg class="mgl-scene" viewBox="0 0 150 70" aria-hidden="true">' + grad +
          '<g class="mgl-bob" transform="translate(4 4)">' + mangoSvg() + '</g>' +
          '<rect x="80" y="20" width="56" height="42" rx="6" fill="#fff" stroke="#E2DCD3" stroke-width="1.5"/>' +
          '<path class="mgl-write" d="M88 32h38M88 41h30M88 50h34" stroke="#C9BFB2" stroke-width="3" stroke-linecap="round" fill="none"/>' +
          '<g class="mgl-pencil"><path d="M97 6l8 4-12 25-8-4z" fill="#FFC93C"/><path d="M97 6l8 4 2-4-8-4z" fill="#F49AA8"/>' +
          '<path d="M85 31l8 4-7 6z" fill="#F5DDB5"/><path d="M86 38l3 1.6-3 2.4z" fill="#2B1B0E"/></g>' +
        '</svg>' +
        // 2) latigazos para apurar: el jefe (con lentes) chasquea el látigo y
        //    el otro manguito abre los ojos de miedo y teclea más rápido.
        '<svg class="mgl-scene" viewBox="0 0 150 70" aria-hidden="true">' +
          '<g transform="translate(0 10) scale(.8)"><g class="mgl-bobY">' + mangoSvg(shades) +
            '<path d="M54 42l10-7" stroke="#2B1B0E" stroke-width="3.4" stroke-linecap="round"/></g></g>' +
          '<path class="mgl-whip" d="M51 38c14-13 30-16 46-10" stroke="#7A4E12" stroke-width="2.4" fill="none" stroke-linecap="round"/>' +
          '<g class="mgl-spark" stroke="#F5A30A" stroke-width="2.2" stroke-linecap="round"><path d="M92 16l-4-5"/><path d="M98 14l1-6"/><path d="M86 22l-6-2"/></g>' +
          '<g transform="translate(96 12) scale(.78)"><g class="mgl-worker">' +
            '<path d="M33 12c5-7 14-8 19-4-4 6-12 8-19 4z" fill="#3E9B5C"/>' +
            '<path d="M32 12c-14 0-24 12-24 26 0 13 10 21 22 21 14 0 26-10 26-24C56 22 46 12 32 12z" fill="url(#mgl-grad)"/>' +
            '<circle cx="19" cy="41" r="3" fill="#F0712A" opacity=".45"/><circle cx="45" cy="41" r="3" fill="#F0712A" opacity=".45"/>' +
            '<g class="mgl-calm"><circle cx="25" cy="34" r="3.3" fill="#2B1B0E"/><circle cx="39" cy="34" r="3.3" fill="#2B1B0E"/>' +
              '<path d="M28 42c2 2.6 6 2.6 8 0" stroke="#2B1B0E" stroke-width="2" fill="none" stroke-linecap="round"/></g>' +
            '<g class="mgl-scared"><circle cx="25" cy="33" r="5.6" fill="#fff" stroke="#2B1B0E" stroke-width="1.4"/>' +
              '<circle cx="39" cy="33" r="5.6" fill="#fff" stroke="#2B1B0E" stroke-width="1.4"/>' +
              '<circle cx="25" cy="33" r="1.8" fill="#2B1B0E"/><circle cx="39" cy="33" r="1.8" fill="#2B1B0E"/>' +
              '<path d="M20 24l8-2M44 24l-8-2" stroke="#2B1B0E" stroke-width="1.8" stroke-linecap="round"/>' +
              '<ellipse cx="32" cy="44" rx="2.6" ry="3.4" fill="#2B1B0E"/></g>' +
            '<path class="mgl-sweat" d="M50 18c2.4 3.4 3.4 6 .4 7.2-3.2-1-2.6-3.6-.4-7.2z" fill="#7CC4F2"/>' +
            '<g class="mgl-hands"><circle cx="20" cy="56" r="3.4" fill="#FFB21A" stroke="#E08A12" stroke-width="1"/>' +
              '<circle cx="44" cy="56" r="3.4" fill="#FFB21A" stroke="#E08A12" stroke-width="1"/></g>' +
          '</g></g>' +
          '<path d="M98 62h34l4 5H94z" fill="#D9D1C6"/><path d="M101 63.5h28" stroke="#BDB3A6" stroke-width="1" stroke-dasharray="2 2"/>' +
        '</svg>' +
        // 3) cargando
        '<svg class="mgl-scene" viewBox="0 0 150 70" aria-hidden="true">' +
          '<g class="mgl-hop" transform="translate(44 0)">' + mangoSvg() + '</g>' +
          '<rect x="30" y="62" width="90" height="6" rx="3" fill="#F1ECE5"/>' +
          '<rect class="mgl-bar" x="30" y="62" width="90" height="6" rx="3" fill="#F5A30A"/>' +
        '</svg>' +
      '</div>' +
      '<div class="mgl-caption"><span>Manguito está escribiendo…</span><span>¡Chas! ¡Apúrate, Manguito!</span><span>Cargando tu respuesta…</span></div>' +
    '</div>';
  }

  const fmtSize = b => !b ? "" : b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + " KB" : (b / 1048576).toFixed(1).replace(".0", "") + " MB";
  const fmtDur = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const VIDEO_NOTE = "Los videos son temporales: Manguito mira algunos cuadros (sin audio) y se borran en 24 horas.";

  // Documentos y videos que mandó el cliente (en su mensaje).
  function fileChipsHtml(files) {
    return (files || []).map(f => {
      if (f.kind === "video") {
        return `<span class="mg-chip-file video">${f.thumb ? `<img src="${esc(f.thumb)}" alt="">` : `<i class="t-video">▶</i>`}` +
          `<span><b>${esc(f.name)}</b><small>Video${f.duration ? " · " + fmtDur(f.duration) : ""} · ${f.thumb ? "temporal, se borra en 24 h" : "ya se borró"}</small></span></span>`;
      }
      return `<span class="mg-chip-file"><i class="t-${f.kind === "pdf" ? "pdf" : "doc"}">${f.kind === "pdf" ? "PDF" : "DOC"}</i>` +
        `<span><b>${esc(f.name)}</b><small>${fmtSize(f.bytes)}${f.available === false ? " · ya no está guardado" : ""}</small></span></span>`;
    }).join("");
  }

  function userMessageEl(m) {
    const el = document.createElement("div");
    el.className = "mg-msg user";
    const imgs = (m.images || []).map(u => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="Imagen enviada" loading="lazy"></a>`).join("");
    const files = fileChipsHtml(m.files);
    el.innerHTML = (imgs ? `<div class="mg-msg-imgs">${imgs}</div>` : "") +
      (files ? `<div class="mg-msg-files">${files}</div>` : "") +
      (m.text ? `<div class="mg-bubble">${esc(m.text)}</div>` : "") +
      (m.text ? `<div class="mg-meta"><button class="mg-act" type="button" data-copy>${IC.copy}Copiar</button><button class="mg-act" type="button" data-edit>${IC.pen}Editar</button></div>` : "");
    el._raw = m.text || "";
    if (m.id) el.dataset.id = m.id;
    return el;
  }

  function assistantMessageEl(m) {
    const el = document.createElement("div");
    el.className = "mg-msg assistant";
    el.innerHTML = '<div class="mg-who"><img src="/assets/manguito-pro.svg" alt=""><b>Manguito</b><span class="mg-tier" hidden></span></div>' +
      '<div class="mg-answer"></div><div class="mg-meta"></div>';
    setAssistant(el, m);
    return el;
  }

  // 👍 👎 y cuánto costó cada respuesta.
  const rateHtml = m => !m.id || m.status === "error" ? "" : `<button class="mg-act mg-rate" type="button" data-rate="1" aria-label="Me gusta" title="Buena respuesta" aria-pressed="${m.rating === 1}">${IC.up}</button>` +
    `<button class="mg-act mg-rate down" type="button" data-rate="-1" aria-label="No me gusta" title="Mala respuesta" aria-pressed="${m.rating === -1}">${IC.up}</button>`;
  const costHtml = m => !(m.cost > 0) ? "" : `<span class="mg-cost" title="Lo que costó esta respuesta, con la lectura de tus archivos y la memoria del chat">${m.cost < 0.01 ? "menos de S/ 0.01" : "S/ " + m.cost.toFixed(2)}</span>`;
  async function rate(btn) {
    const el = btn.closest(".mg-msg"), on = btn.getAttribute("aria-pressed") === "true", v = on ? 0 : Number(btn.dataset.rate);
    const paint = n => el.querySelectorAll("[data-rate]").forEach(b => b.setAttribute("aria-pressed", String(Number(b.dataset.rate) === n)));
    paint(v);
    try { await api(`/messages/${el.dataset.id}/rating`, jsonBody("POST", { rating: v })); if (v < 0) toast("Gracias por avisar. Nos ayuda a mejorar."); }
    catch (err) { paint(on ? Number(btn.dataset.rate) : 0); toast(err.message); }
  }

  // ‹ 2 de 2 › entre las versiones de una respuesta, y de dónde salió la información.
  const verHtml = m => !(m.versions > 1) ? "" : `<span class="mg-ver"><button type="button" data-ver="${m.version - 1}" aria-label="Respuesta anterior"${m.version > 0 ? "" : " disabled"}>‹</button>` +
    `<span>${m.version + 1} de ${m.versions}</span><button type="button" data-ver="${m.version + 1}" aria-label="Respuesta siguiente"${m.version < m.versions - 1 ? "" : " disabled"}>›</button></span>`;
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const srcHtml = m => {
    const list = (m.sources || []).filter(s => /^https?:\/\//i.test(s.url) && host(s.url));
    return !list.length ? "" : `<div class="mg-src"><b>🌐 Fuentes</b>${list.map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer nofollow" title="${esc(s.title || s.url)}">${esc(host(s.url))}</a>`).join("")}</div>`;
  };
  /** «Editar» y «Otra respuesta» solo van en el último intercambio (y no en imágenes o videos creados). */
  function markLast() {
    const all = [...$("mg-messages").querySelectorAll(".mg-msg")], last = all[all.length - 1];
    const reply = last && last.classList.contains("assistant") ? last : null, user = reply ? all[all.length - 2] : last;
    const media = !!reply && /\[\[mgmedia:/.test(reply._raw || "");
    all.forEach(el => {
      const e = el.querySelector("[data-edit]"), a = el.querySelector("[data-again]");
      if (e) e.hidden = el !== user || !el.dataset.id || media || state.streaming;
      if (a) a.hidden = el !== reply || !el.dataset.id || media || state.streaming || !user || !user.classList.contains("user");
    });
  }

  new MutationObserver(markLast).observe($("mg-messages"), { childList: true });

  function setAssistant(el, m) {
    el._raw = m.text || "";
    el._m = m;
    if (m.id) el.dataset.id = m.id;
    const tier = el.querySelector(".mg-tier");
    tier.hidden = !m.label;
    tier.textContent = m.label || "";
    const answer = el.querySelector(".mg-answer");
    if (m.typing && !m.text) answer.innerHTML = loaderHtml() + (m.web ? '<div class="mg-queued">🌐 Buscando en internet…</div>' : "") + (m.queued ? '<div class="mg-queued">⏳ En cola: empieza apenas termine tu respuesta anterior</div>' : "");
    else answer.innerHTML = md(m.text, { final: !m.live }) || "";
    if (m.wait) answer.insertAdjacentHTML("beforeend", `<div class="mg-wait">${esc(m.wait)}</div>`);
    if (m.status === "stopped") answer.insertAdjacentHTML("beforeend", '<div class="mg-note">Respuesta detenida.</div>');
    if (m.status === "error") {
      const buy = m.code && /^(no_balance|no_access)$/.test(m.code) && state.store && state.store.enabled;
      answer.insertAdjacentHTML("beforeend", `<div class="mg-note">${esc(m.error || "No se pudo responder. Intenta de nuevo.")}` +
        (buy ? ` <button type="button" data-open-plans>${m.code === "no_access" ? "Ver paquetes" : "Recargar"}</button>` : "") +
        (m.retry && !m.typing ? ' <button type="button" data-retry>Reintentar</button>' : "") + "</div>");
    }
    if (!m.typing && !m.live && m.text) answer.insertAdjacentHTML("beforeend", srcHtml(m));
    const meta = el.querySelector(".mg-meta");
    meta.innerHTML = !m.typing && !m.live && m.text
      ? verHtml(m) + `<button class="mg-act" type="button" data-copy>${IC.copy}Copiar</button><button class="mg-act" type="button" data-share-msg>${IC.share}Compartir</button>` +
        (m.id && m.status !== "error" ? `<button class="mg-act" type="button" data-again hidden title="Responde lo mismo de otra forma. Se cobra como una respuesta normal.">${IC.again}Otra respuesta</button>` : "") +
        (state.mode === "code" && window.MangoCode && window.MangoCode.extractFiles(m.text).length > 1 ? `<button class="mg-act" type="button" data-zip-msg>📦 Descargar proyecto</button>` : "") + rateHtml(m) + costHtml(m)
      : "";
  }

  function scrollToEnd(force) {
    const t = $("mg-thread");
    if (force || t.scrollHeight - t.scrollTop - t.clientHeight < 160) t.scrollTop = t.scrollHeight;
  }

  function renderMessages(list, conv, live) {
    const box = $("mg-messages");
    box.innerHTML = "";
    if (conv && conv.summary && conv.compacted > 0) {
      const d = document.createElement("details");
      d.className = "mg-summary";
      d.innerHTML = `<summary>📦 ${conv.compacted} mensaje(s) anteriores resumidos para ahorrar espacio</summary><div>${esc(conv.summary)}</div>`;
      box.appendChild(d);
    }
    list.forEach((m, i) => {
      if (m.role === "user") { box.appendChild(userMessageEl(m)); return; }
      const el = assistantMessageEl(i === list.length - 1 && m.status === "error" ? { ...m, retry: true } : m);
      box.appendChild(el);
    });
    // El último mensaje se quedó sin respuesta (se reinició el servidor a la mitad): se puede reintentar.
    const end = list[list.length - 1];
    if (end && end.role === "user" && !live) box.appendChild(assistantMessageEl({ text: "", status: "error", retry: true, error: "La respuesta a este mensaje no llegó." }));
    $("mg-hello").hidden = list.length > 0 || !!(conv && conv.compacted > 0);
    $("mg-share").hidden = !state.convId;
    $("mg-chatmem-btn").hidden = !state.convId;
    if (!live) markLast();
    scrollToEnd(true);
    refreshFiles();
  }

  // Imagen que ya se borró (las imágenes duran 14 días): aviso en su lugar.
  document.addEventListener("error", e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.closest(".mg-msg-imgs")) return;
    const span = document.createElement("span");
    span.className = "mg-img-gone";
    span.textContent = "Imagen vencida (se borran a los 14 días)";
    (img.closest("a") || img).replaceWith(span);
  }, true);

  // Texto real de un bloque de código (sin números de línea).
  function codeText(box) {
    const lines = box.querySelectorAll("pre .ln");
    return lines.length ? [...lines].map(l => l.textContent).join("\n") : box.querySelector("pre").textContent;
  }

  // Copiar / compartir / planes (delegado)
  // Barra de saldo: al tocarla muestra/oculta el monto.
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest(".mg-saldo");
    if (!b) return;
    const a = b.querySelector(".mg-saldo-amt");
    if (a) a.hidden = !a.hidden;
  });
  if (window.MangoSVG) window.MangoSVG.bind(toast);
  // Imágenes, videos y lectura con motores externos (manguito-media.js).
  if (window.MangoPacks) window.MangoPacks.bind({ state, toast, openModal, closeModal, startCheckout });
  if (window.MangoMedia) window.MangoMedia.bind({ state, toast, openConversation, loadConversations, refreshMeter, scrollToEnd, renderThumbs, userMessageEl });
  document.addEventListener("click", e => {
    const code = e.target.closest("[data-copy-code]");
    if (code) { copyText(codeText(code.closest(".mg-code"))); return; }
    const dl = e.target.closest("[data-dl-code]");
    if (dl) {
      const box = dl.closest(".mg-code");
      if (window.MangoCode && box && box.dataset.path) window.MangoCode.saveFile({ path: box.dataset.path, code: codeText(box) });
      return;
    }
    const zm = e.target.closest("[data-zip-msg]");
    if (zm) { downloadProject(window.MangoCode.latestFiles([zm.closest(".mg-msg")._raw || ""])); return; }
    const btn = e.target.closest("[data-copy]");
    if (btn) { copyText(btn.closest(".mg-msg")._raw || ""); return; }
    const sh = e.target.closest("[data-share-msg]");
    if (sh) { openShare(sh.closest(".mg-msg")); return; }
    const ver = e.target.closest("[data-ver]");
    if (ver) { showVersion(ver.closest(".mg-msg"), Number(ver.dataset.ver)); return; }
    const again = e.target.closest("[data-again]");
    if (again) { otherAnswer(again.closest(".mg-msg")); return; }
    const ed = e.target.closest("[data-edit]");
    if (ed) { editMessage(ed.closest(".mg-msg")); return; }
    const rt = e.target.closest("[data-rate]");
    if (rt) { rate(rt); return; }
    if (e.target.closest("[data-open-plans]")) { showPlans(true); return; }
  });

  // ── Conversaciones (agrupadas por fecha, con buscador) ──
  function groupOf(ms) {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ms >= start) return "Hoy";
    if (ms >= start - 864e5) return "Ayer";
    if (ms >= start - 7 * 864e5) return "Últimos 7 días";
    if (ms >= start - 30 * 864e5) return "Últimos 30 días";
    return "Anteriores";
  }

  function renderConversations() {
    const q = $("mg-search").value.trim().toLowerCase();
    const list = state.conversations.filter(c => (c.mode || "chat") === state.mode && (!q || String(c.title || "").toLowerCase().includes(q)));
    let html = "", last = "";
    for (const c of list) {
      const g = groupOf(sqlDate(c.updatedAt));
      if (g !== last) { html += `<p class="mg-group">${g}</p>`; last = g; }
      html += `<div class="mg-conv-row${c.id === state.convId ? " active" : ""}">` +
        `<button class="mg-conv" type="button" data-open="${c.id}" title="${esc(c.title || "Conversación")}">${esc(c.title || "Conversación")}</button>` +
        `<button class="mg-conv-del" type="button" data-ren="${c.id}" aria-label="Cambiar nombre" title="Cambiar nombre">${IC.pen}</button>` +
        `<button class="mg-conv-del" type="button" data-del="${c.id}" aria-label="Borrar">${IC.trash}</button></div>`;
    }
    $("mg-conv-nav").innerHTML = html;
    const mine = state.conversations.filter(c => (c.mode || "chat") === state.mode).length;
    $("mg-conv-empty").hidden = mine > 0;
    $("mg-conv-empty").textContent = state.mode === "code" ? "Aún no tienes proyectos de Manguito Code." : "Aún no tienes conversaciones.";
    if (mine && !list.length) { $("mg-conv-empty").hidden = false; $("mg-conv-empty").textContent = "Sin resultados."; }
  }
  $("mg-search").addEventListener("input", renderConversations);

  async function loadConversations() {
    try { state.conversations = (await api("/conversations")).conversations || []; } catch { state.conversations = []; }
    renderConversations();
  }

  /** Cambia el nombre ahí mismo, en la lista. */
  function renameConversation(id) {
    const c = state.conversations.find(x => x.id === id), b = $("mg-conv-nav").querySelector(`[data-open="${id}"]`);
    if (!c || !b) return;
    const i = document.createElement("input");
    i.className = "mg-conv-edit"; i.maxLength = 60; i.value = c.title || ""; i.setAttribute("aria-label", "Nombre del chat"); i.enterKeyHint = "done";
    b.replaceWith(i); i.focus(); i.select();
    let done = false;
    const end = async save => {
      if (done) return; done = true;
      const t = i.value.replace(/\s+/g, " ").trim(), old = c.title;
      if (save && t && t !== old) {
        c.title = t;
        if (state.convId === id) $("mg-title").textContent = t;
        try { await api("/conversations/" + id, jsonBody("PATCH", { title: t })); }
        catch (err) { c.title = old; if (state.convId === id) $("mg-title").textContent = old; toast(err.message); }
      }
      renderConversations();
    };
    i.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); end(true); } else if (e.key === "Escape") { e.stopPropagation(); end(false); } });
    i.addEventListener("blur", () => end(true));
  }

  async function openConversation(id) {
    leaveRun();
    closeSide();
    showView("chat");
    const turn = state.opening = {}; // si toca otro chat mientras carga, gana el último
    try {
      const data = await api("/conversations/" + id);
      if (state.opening !== turn || state.streaming) return;
      state.convId = data.conversation.id;
      applyMode(data.conversation.mode === "code" ? "code" : "chat");
      $("mg-title").textContent = data.conversation.title || "Manguito Pro";
      state.serverFiles = Array.isArray(data.files) ? data.files : [];
      renderMessages(data.messages || [], data.conversation, !!data.run);
      renderConversations();
      try { localStorage.setItem("mg_conv", String(state.convId)); } catch { /* sin storage */ }
      if (data.run) resumeRun(data.run, data.messages || [], data.replacing);
    } catch (err) { toast(err.message); }
  }

  function newConversation() {
    leaveRun();
    state.opening = null;
    state.convId = null;
    state.serverFiles = [];
    showView("chat");
    $("mg-title").textContent = state.mode === "code" ? "Manguito Code" : "Manguito Pro";
    renderMessages([]);
    renderConversations();
    closeSide();
    try { localStorage.removeItem("mg_conv"); } catch { /* sin storage */ }
    $("mg-input").focus();
  }

  async function deleteConversation(id) {
    if (!confirm("¿Borrar esta conversación?")) return;
    try {
      await api("/conversations/" + id, { method: "DELETE" });
      state.conversations = state.conversations.filter(c => c.id !== id);
      if (state.convId === id) newConversation();
      renderConversations();
    } catch (err) { toast(err.message); }
  }

  $("mg-conv-nav").addEventListener("click", e => {
    const del = e.target.closest("[data-del]");
    if (del) { deleteConversation(Number(del.dataset.del)); return; }
    const ren = e.target.closest("[data-ren]");
    if (ren) { renameConversation(Number(ren.dataset.ren)); return; }
    const open = e.target.closest("[data-open]");
    if (open) openConversation(Number(open.dataset.open));
  });
  $("mg-new").addEventListener("click", newConversation);

  // Cajón lateral (celular)
  function openSide() { $("mg-side").classList.add("open"); $("mg-scrim").hidden = false; }
  function closeSide() { $("mg-side").classList.remove("open"); $("mg-scrim").hidden = true; }
  $("mg-side-open").addEventListener("click", openSide);
  $("mg-side-close").addEventListener("click", closeSide);
  $("mg-scrim").addEventListener("click", closeSide);

  // Menú de la cuenta
  function toggleMenu(open) {
    const m = $("mg-menu");
    const on = open === undefined ? m.hidden : open;
    m.hidden = !on;
    $("mg-menu-btn").setAttribute("aria-expanded", String(on));
  }
  $("mg-menu-btn").addEventListener("click", e => { e.stopPropagation(); toggleMenu(); });
  document.addEventListener("click", e => { if (!$("mg-menu").hidden && !e.target.closest(".mg-account")) toggleMenu(false); });
  $("mg-menu").addEventListener("click", e => {
    const b = e.target.closest("[data-menu]");
    if (!b) return;
    toggleMenu(false);
    closeSide();
    const k = b.dataset.menu;
    if (k === "plans") showPlans(true);
    if (k === "memory") openMemory();
    if (k === "links") openLinks();
    if (k === "wipe") openWipe();
    if (k === "key-logout") keyLogout();
  });

  // ── Vistas: chat / planes / puerta ──
  function showView(v) {
    const changed = state.view !== v;
    state.view = v;
    // Entrada suave de la vista nueva.
    const el = $(v === "chat" ? "mg-thread" : v === "plans" ? "mg-plans" : "mg-gate");
    if (changed && el) { el.classList.remove("mg-view-in"); void el.offsetWidth; el.classList.add("mg-view-in"); }
    $("mg-thread").hidden = v !== "chat";
    $("mg-composer").hidden = v !== "chat";
    $("mg-plans").hidden = v !== "plans";
    document.body.classList.toggle("mg-landing", v === "plans" && !state.allowed); // portada: página propia
    $("mg-gate").hidden = v !== "gate";
    if (v !== "chat") { $("mg-banner").hidden = true; $("mg-share").hidden = true; $("mg-chatmem-btn").hidden = true; }
    else { $("mg-share").hidden = !state.convId; $("mg-chatmem-btn").hidden = !state.convId; renderBanner(); }
    syncLive();
  }
  // Manguito Code «en vivo»: el panel de proyecto solo aparece en modo Code con el chat a la vista.
  function syncLive() {
    const live = state.mode === "code" && state.view === "chat";
    document.body.classList.toggle("mg-live-on", live);
    const p = $("mg-live"); if (p) p.hidden = !live;
    const mt = $("mg-mobtabs"); if (mt) mt.hidden = !live;
    if (window.MangoLive) window.MangoLive.setActive(live);
  }

  function gate(title, text, loginBtn, keyBtn) {
    showView("gate");
    $("mg-gate-title").textContent = title;
    $("mg-gate-text").textContent = text;
    $("mg-gate-btn").hidden = !loginBtn;
    $("mg-gate-key").hidden = !keyBtn;
  }
  $("mg-gate-key").addEventListener("click", () => keyLogout());

  // ── Portada: entrar con el correo (js/manguito-entrar.js) o con una key de antes ──
  function formatKey(v) {
    let s = String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (s.startsWith("MANGO")) s = s.slice(5);
    s = s.slice(0, 12);
    return s ? "MANGO-" + (s.match(/.{1,4}/g) || []).join("-") : "";
  }
  function showCover(message, conKey) {
    document.body.classList.add("mg-cover-on");
    $("mg-cover").hidden = false;
    $("mg-cover").classList.remove("mg-cover-out");
    window.MangoEntrar.show(message, conKey);
  }
  function leaveCover() {
    if (location.hash === "#key") history.replaceState(null, "", location.pathname);
    $("mg-cover").classList.add("mg-cover-out");
    setTimeout(() => { $("mg-cover").hidden = true; document.body.classList.remove("mg-cover-on"); init(); }, 380);
  }
  window.MangoEntrar.done = leaveCover;
  const keyInput = $("mg-key-input");
  keyInput.addEventListener("blur", () => { const f = formatKey(keyInput.value); if (f.replace(/[^A-Z0-9]/g, "").length === 17) keyInput.value = f; });
  keyInput.addEventListener("input", () => {
    // Mientras escribe: solo mayúsculas; al pegar una key completa, se ordena sola.
    const up = keyInput.value.toUpperCase().replace(/[^A-Z0-9-]/g, "");
    const f = formatKey(up);
    keyInput.value = up.replace(/[^A-Z0-9]/g, "").length >= 12 && f.replace(/[^A-Z0-9]/g, "").length === 17 ? f : up;
    $("mg-key-error").hidden = true;
    $("mg-key-form").classList.remove("shake");
  });
  $("mg-key-form").addEventListener("submit", async e => {
    e.preventDefault();
    const key = formatKey(keyInput.value);
    const err = $("mg-key-error"), btn = $("mg-key-btn"), card = $("mg-key-form");
    if (key.replace(/[^A-Z0-9]/g, "").length !== 17) {
      err.textContent = "La key tiene este formato: MANGO-XXXX-XXXX-XXXX"; err.hidden = false;
      card.classList.remove("shake"); void card.offsetWidth; card.classList.add("shake");
      return;
    }
    btn.disabled = true; btn.classList.add("loading");
    try {
      await api("/api/store/ai-public/key-login", jsonBody("POST", { key }));
      window.MangoEntrar.conKey(); // la próxima vez se abre directo en su key
      leaveCover();
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
      card.classList.remove("shake"); void card.offsetWidth; card.classList.add("shake");
    } finally { btn.disabled = false; btn.classList.remove("loading"); }
  });
  async function keyLogout() {
    try { await api("/api/store/ai-public/key-logout", jsonBody("POST", {})); } catch { /* igual sale */ }
    try { localStorage.removeItem("mg_conv"); } catch { /* sin storage */ }
    location.replace("/manguito/");
  }

  // ── Imágenes: achicar en el navegador y subir una por una ──
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { resolve({ img, url }); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("No se pudo leer la imagen.")); };
      img.src = url;
    });
  }

  async function compress(file) {
    const { img, url } = await loadImage(file);
    try {
      let w = img.naturalWidth, h = img.naturalHeight;
      const scale = Math.min(1, IMG_MAX_SIDE / Math.max(w, h));
      w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // PNG transparente → fondo blanco
      ctx.drawImage(img, 0, 0, w, h);
      let blob = null;
      // Hasta ~350 KB: primero baja la calidad y, si aún pesa, reduce el tamaño.
      for (let step = 0; step < 4; step++) {
        for (const q of [0.82, 0.7, 0.58, 0.46]) {
          blob = await new Promise(r => canvas.toBlob(r, "image/jpeg", q));
          if (blob && blob.size <= IMG_TARGET_BYTES) break;
        }
        if (blob && blob.size <= IMG_TARGET_BYTES) break;
        w = Math.max(1, Math.round(w * 0.8)); h = Math.max(1, Math.round(h * 0.8));
        canvas.width = w; canvas.height = h;
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
      }
      if (!blob || blob.size > UPLOAD_MAX_BYTES) throw new Error("La imagen es muy pesada.");
      return blob;
    } finally { URL.revokeObjectURL(url); }
  }

  function renderThumbs() {
    const box = $("mg-thumbs");
    box.hidden = state.pending.length === 0;
    const rm = p => `<button type="button" data-rm="${p.key}" aria-label="Quitar">✕</button>`;
    box.innerHTML = state.pending.map(p => {
      const cls = "mg-thumb" + (p.loading ? " loading" : "");
      if (p.kind === "doc") {
        return `<div class="${cls} doc" title="${esc(p.name)}"><i class="t-${p.docKind === "pdf" ? "pdf" : "doc"}">${p.docKind === "pdf" ? "PDF" : "DOC"}</i><span>${esc(p.name)}</span>${rm(p)}</div>`;
      }
      if (p.kind === "video") {
        return `<div class="${cls} video" title="${esc(p.name)}">${p.url ? `<img src="${esc(p.url)}" alt="">` : ""}<span class="mg-thumb-badge">▶ ${p.duration ? fmtDur(p.duration) : "video"}</span>${rm(p)}</div>`;
      }
      return `<div class="${cls}"><img src="${esc(p.url)}" alt="">${rm(p)}</div>`;
    }).join("") + (state.pending.some(p => p.kind === "video") ? `<p class="mg-thumbs-note">🎬 ${VIDEO_NOTE}</p>` : "") +
      state.pending.filter(p => p.loading && p.status).map(p => `<p class="mg-thumbs-note" role="status">📄 ${esc(p.status)}</p>`).join("");
    updateSend();
  }
  $("mg-thumbs").addEventListener("click", e => {
    const rm = e.target.closest("[data-rm]");
    if (!rm) return;
    state.pending = state.pending.filter(p => String(p.key) !== rm.dataset.rm);
    renderThumbs();
  });

  /** Sube un archivo (en partes si pasa de ~1 MB). */
  async function uploadBlob(blob, kind, name) {
    const total = Math.max(1, Math.ceil(blob.size / CHUNK));
    let id = "", data = null;
    for (let part = 0; part < total; part++) {
      const fd = new FormData();
      fd.append("kind", kind); fd.append("name", name || ""); fd.append("total", String(total)); fd.append("part", String(part));
      if (id) fd.append("id", id);
      fd.append("file", blob.slice(part * CHUNK, (part + 1) * CHUNK), name || "archivo");
      data = await api("/upload", { method: "POST", body: fd });
      id = data.id;
    }
    return data;
  }

  let keySeq = 0;
  const isVideo = f => /^video\//.test(f.type) || /\.(mp4|mov|m4v|webm|3gp|mkv|avi)$/i.test(f.name || "");
  const isImage = f => /^image\/(png|jpe?g|webp|gif|heic|heif|bmp)$/.test(f.type);
  const count = kind => state.pending.filter(p => p.kind === kind).length;

  async function addFiles(files) {
    if (state.view !== "chat" || !state.allowed) return;
    for (const file of [...files]) {
      if (isImage(file)) await addImage(file);
      else if (isVideo(file)) await addVideo(file);
      else await addDoc(file);
    }
  }

  async function addImage(file) {
    if (count("image") >= MAX_IMAGES) { toast(`Máximo ${MAX_IMAGES} imágenes por mensaje.`); return; }
    const p = { key: ++keySeq, kind: "image", url: "", id: null, loading: true };
    state.pending.push(p);
    try {
      const blob = await compress(file);
      p.url = URL.createObjectURL(blob);
      renderThumbs();
      p.id = (await uploadBlob(blob, "image", "imagen.jpg")).id;
      p.loading = false;
    } catch (err) {
      state.pending = state.pending.filter(x => x !== p);
      toast(err.message || "No se pudo subir la imagen.");
    }
    renderThumbs();
  }

  async function addDoc(file) {
    if (count("doc") >= MAX_DOCS) { toast(`Máximo ${MAX_DOCS} documentos por mensaje.`); return; }
    const p = { key: ++keySeq, kind: "doc", docKind: /\.pdf$/i.test(file.name || "") ? "pdf" : "text", name: file.name || "documento", bytes: file.size, id: null, loading: true };
    state.pending.push(p);
    renderThumbs();
    try {
      const isPdf = p.docKind === "pdf";
      const setStatus = t => { if (p.status !== t) { p.status = t; renderThumbs(); } };
      if (isPdf) setStatus("Leyendo PDF…");
      const d = await window.MangoFiles.readDocument(file, {
        onProgress: e => setStatus(e.phase === "text" ? `Leyendo PDF… página ${e.page}/${e.total}` : `Mirando imágenes… ${e.page}/${e.total}`),
      });
      p.docKind = d.fromPdf ? "pdf" : d.kind;
      if (d.fromPdf) setStatus("Subiendo…");
      p.id = (await uploadBlob(d.blob, d.kind, d.name)).id;
      if (d.shots && d.shots.length) {
        p.pages = [];
        for (const sh of d.shots) {
          p.pages.push({ id: (await uploadBlob(sh.blob, "pdfpage", `pagina-${sh.n}.jpg`)).id, n: sh.n });
        }
      }
      p.status = "";
      p.loading = false;
      if (d.note) toast(`«${d.name}»: ${d.note}`);
    } catch (err) {
      state.pending = state.pending.filter(x => x !== p);
      toast(err.message || "No se pudo subir el documento.");
    }
    renderThumbs();
  }

  async function addVideo(file) {
    if (count("video") >= 1) { toast("Solo 1 video por mensaje."); return; }
    const p = { key: ++keySeq, kind: "video", name: file.name || "video", bytes: file.size, url: "", frames: [], duration: 0, loading: true };
    state.pending.push(p);
    renderThumbs();
    toast("🎬 " + VIDEO_NOTE);
    try {
      const v = await window.MangoFiles.videoFrames(file);
      p.duration = v.duration;
      p.url = URL.createObjectURL(v.frames[0]);
      renderThumbs();
      for (let i = 0; i < v.frames.length; i++) {
        p.frames.push((await uploadBlob(v.frames[i], "frame", `cuadro-${i + 1}.jpg`)).id);
      }
      p.loading = false;
    } catch (err) {
      state.pending = state.pending.filter(x => x !== p);
      toast(err.message || "No se pudo leer el video.");
    }
    renderThumbs();
  }

  $("mg-file").addEventListener("change", e => { const f = [...e.target.files]; e.target.value = ""; addFiles(f); });

  // Pegar (Ctrl+V) y arrastrar archivos
  document.addEventListener("paste", e => {
    if (!e.clipboardData || !$("mg-modal").hidden) return;
    const files = [...e.clipboardData.items].filter(it => it.kind === "file").map(it => it.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  let dragDepth = 0;
  const main = $("mg-main");
  main.addEventListener("dragenter", e => { if (state.view === "chat" && [...(e.dataTransfer?.types || [])].includes("Files")) { dragDepth++; $("mg-drop").hidden = false; } });
  main.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("mg-drop").hidden = true; });
  main.addEventListener("dragover", e => { if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault(); });
  main.addEventListener("drop", e => {
    dragDepth = 0; $("mg-drop").hidden = true;
    if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); }
  });

  // ── Escribir y enviar ──
  const input = $("mg-input");
  function autosize() { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, window.innerHeight * 0.4) + "px"; }
  function updateSend() {
    const uploading = state.pending.some(p => p.loading);
    const im = state.meter && state.meter.images;
    const blocked = state.meter && !state.meter.canChat && !(im && im.only);
    $("mg-send").disabled = state.streaming || blocked || uploading || (!input.value.trim() && !state.pending.length);
  }
  input.addEventListener("input", () => { autosize(); updateSend(); });
  input.addEventListener("keydown", e => {
    // Enter envía; Shift+Enter (o el celular) hace salto de línea.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) {
      e.preventDefault();
      if (!$("mg-send").disabled) $("mg-composer").requestSubmit();
    }
  });
  if (matchMedia("(pointer: coarse)").matches) $("mg-box-hint").textContent = "";

  window.MangoIdeas.bind(input, () => $("mg-file").click());
  $("mg-sugg-img").addEventListener("click", e => {
    const b = e.target.closest("[data-prompt]");
    if (!b) return;
    input.value = b.dataset.prompt;
    autosize(); updateSend(); input.focus();
    if (b.dataset.attach) $("mg-file").click();
  });

  // ═══ Manguito Code ═══
  // Mismo chat, mismos modelos y créditos; cambia la ropa (tema oscuro) y las
  // instrucciones del modelo (las pone el servidor según el modo de la
  // conversación). Los archivos se juntan y se arman en este navegador.
  const CODE_HELLO = { chat: "¿En qué te ayudo hoy?", code: "¿Qué construimos hoy?" };
  let modeTimer = null;
  function applyMode(mode, animate) {
    mode = mode === "code" ? "code" : "chat";
    const changed = state.mode !== mode;
    state.mode = mode;
    if (changed && animate) {
      document.body.classList.add("mg-switching");
      clearTimeout(modeTimer);
      modeTimer = setTimeout(() => document.body.classList.remove("mg-switching"), 600);
    }
    const code = mode === "code";
    // Tema claro por defecto; el oscuro (mg-dark) sigue disponible con mg_theme=dark en el navegador.
    let darkPref = false; try { darkPref = localStorage.getItem("mg_theme") === "dark"; } catch { /* sin storage */ }
    const dark = code && darkPref;
    document.body.classList.toggle("mg-dark", dark);
    const mm = $("mg-modebar").querySelector(".mg-mode");
    mm.dataset.mode = mode;
    for (const b of mm.querySelectorAll("[data-mode]")) b.setAttribute("aria-selected", b.dataset.mode === mode ? "true" : "false");
    $("mg-code-tools").hidden = !code;
    $("mg-hello-title").textContent = CODE_HELLO[mode];
    $("mg-hello-code").hidden = !code;
    $("mg-sugg").hidden = code; $("mg-ideas").hidden = code;
    $("mg-sugg-code").hidden = !code;
    $("mg-input").placeholder = code ? "Describe tu proyecto…" : "Escribe tu mensaje…";
    $("mg-foot").textContent = code ? "Manguito Code escribe el código; no lo ejecuta. Revísalo antes de usarlo." : "Manguito Pro puede equivocarse. Revisa la información importante.";
    const tc = document.querySelector('meta[name="theme-color"]'); if (tc) tc.content = dark ? "#14110E" : "#FFFFFF";
    const cs = document.querySelector('meta[name="color-scheme"]'); if (cs) cs.content = dark ? "dark" : "light";
    if (!code) closeFiles();
    syncLive();
    if (!state.convId) $("mg-title").textContent = code ? "Manguito Code" : "Manguito Pro";
    try { localStorage.setItem("mg_mode", mode); } catch { /* sin storage */ }
    if (changed) { renderConversations(); refreshFiles(); }
  }
  function setMode(mode) {
    if (state.streaming || mode === state.mode) return;
    applyMode(mode, true);
    // Un chat abierto es de un solo modo: al cambiar, se empieza uno nuevo.
    const cur = state.conversations.find(c => c.id === state.convId);
    if (state.convId && cur && (cur.mode || "chat") !== mode) newConversation();
    else if (state.convId && !cur) newConversation();
  }
  $("mg-modebar").addEventListener("click", e => {
    const b = e.target.closest("[data-mode]");
    if (b) setMode(b.dataset.mode);
  });

  // Archivos con ruta detectados en la conversación (el último contenido de cada uno).
  function projectFiles() {
    if (!window.MangoCode) return [];
    const texts = [...$("mg-messages").querySelectorAll(".mg-msg.assistant")].map(el => el._raw || "");
    // Primero lo que guarda el servidor (por si los mensajes viejos ya se limpiaron);
    // lo que aparece en pantalla es más reciente y lo reemplaza.
    const map = new Map((state.serverFiles || []).map(f => [f.path, f]));
    for (const f of window.MangoCode.latestFiles(texts)) map.set(f.path, f);
    return [...map.values()];
  }
  let openedFile = null;
  function refreshFiles(fromResponse) {
    if (window.MangoVisor && !state.streaming) window.MangoVisor.update(fromResponse === true);
    if (state.mode !== "code") return;
    const files = projectFiles();
    state.files = files;
    $("mg-zip-btn").disabled = !files.length;
    const n = $("mg-files-n"); n.hidden = !files.length; n.textContent = String(files.length);
    if (!$("mg-files").hidden) renderFilesPanel();
    if (window.MangoLive) window.MangoLive.update(files, state.streaming ? writingPath(state.streamText) : null, !state.streaming);
  }
  // Archivo que la IA está escribiendo ahora (bloque con ruta aún sin cerrar).
  function writingPath(text) {
    if (!text || !window.MangoCode) return null;
    const lines = String(text).split("\n");
    let open = -1;
    for (let i = 0; i < lines.length; i++) {
      if (open < 0) { if (/^\s*```/.test(lines[i])) open = i; }
      else if (/^\s*```\s*$/.test(lines[i])) open = -1;
    }
    if (open < 0) return null;
    const f = window.MangoCode.extractFiles(lines.slice(open).join("\n"))[0];
    return f ? f.path : null;
  }
  const FILE_ICON = { js: "🟨", ts: "🟦", tsx: "🟦", jsx: "🟨", json: "🧾", html: "🌐", css: "🎨", py: "🐍", md: "📝", sh: "⌨️", sql: "🗄️", java: "☕", go: "🐹", rs: "🦀", php: "🐘", yml: "⚙️", yaml: "⚙️" };
  function treeHtml(node, depth) {
    return node.children.map(n => n.file
      ? `<button type="button" class="mg-tf-file d${Math.min(depth, 8)}" role="treeitem" data-file="${esc(n.file.path)}"><span aria-hidden="true">${FILE_ICON[n.file.lang] || FILE_ICON[(n.name.split(".").pop() || "").toLowerCase()] || "📄"}</span><span>${esc(n.name)}</span></button>`
      : `<div class="mg-tf-dir d${Math.min(depth, 8)}" role="group"><span aria-hidden="true">📂</span><span>${esc(n.name)}</span></div>${treeHtml(n, depth + 1)}`).join("");
  }
  function renderFilesPanel() {
    const files = state.files || [], C = window.MangoCode;
    const tree = $("mg-files-tree"), view = $("mg-files-view");
    const f = openedFile && files.find(x => x.path === openedFile);
    if (f) {
      tree.hidden = true; view.hidden = false;
      view.innerHTML = `<div class="mg-fv-head"><button type="button" class="mg-ctool" data-fv-back>← Archivos</button><span class="mg-fv-name" title="${esc(f.path)}">${esc(f.path)}</span>` +
        `<button type="button" class="mg-ctool" data-fv-copy>Copiar</button><button type="button" class="mg-ctool" data-fv-dl>⬇</button></div>` +
        `<div class="mg-code mg-code-n"><pre><code>${C.highlightHtml(f.code, f.lang)}</code></pre></div>`;
    } else {
      openedFile = null; view.hidden = true; tree.hidden = false;
      tree.innerHTML = files.length ? treeHtml(C.buildTree(files), 0) : '<p class="mg-files-empty">Aún no hay archivos. Pídele a Manguito Code que cree un proyecto y aquí aparecerán sus archivos.</p>';
    }
  }
  function openFiles() {
    if (window.MangoVisor) window.MangoVisor.close();
    $("mg-files").hidden = false;
    $("mg-files-btn").setAttribute("aria-expanded", "true");
    renderFilesPanel();
  }
  function closeFiles() {
    $("mg-files").hidden = true;
    $("mg-files-btn").setAttribute("aria-expanded", "false");
  }
  $("mg-files-btn").addEventListener("click", () => { if ($("mg-files").hidden) { refreshFiles(); openFiles(); } else closeFiles(); });
  $("mg-files-close").addEventListener("click", closeFiles);
  $("mg-files").addEventListener("click", e => {
    const f = e.target.closest("[data-file]");
    if (f) { openedFile = f.dataset.file; renderFilesPanel(); return; }
    if (e.target.closest("[data-fv-back]")) { openedFile = null; renderFilesPanel(); return; }
    const file = (state.files || []).find(x => x.path === openedFile);
    if (!file) return;
    if (e.target.closest("[data-fv-copy]")) copyText(file.code);
    else if (e.target.closest("[data-fv-dl]")) window.MangoCode.saveFile(file);
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("mg-files").hidden) closeFiles(); });

  function downloadProject(files) {
    if (!files || !files.length) { toast("No hay archivos con ruta para descargar."); return; }
    const conv = state.conversations.find(c => c.id === state.convId);
    try {
      window.MangoCode.saveZip(files, (conv && conv.title) || "proyecto");
      toast("📦 Proyecto armado: " + files.length + " archivo" + (files.length === 1 ? "" : "s"));
    } catch { toast("No se pudo armar el .zip."); }
  }
  $("mg-zip-btn").addEventListener("click", () => downloadProject(projectFiles()));
  if (window.MangoVisor) window.MangoVisor.init({ getFiles: projectFiles, copyText: t => copyText(t), downloadProject, closeFiles, toast });
  if (window.MangoLive) window.MangoLive.init({ copyText: t => copyText(t), downloadProject, toast });

  $("mg-sugg-code").addEventListener("click", e => {
    const b = e.target.closest("[data-prompt]");
    if (!b) return;
    input.value = b.dataset.prompt;
    autosize(); updateSend(); input.focus();
  });

  // Menú «⋯» de la barra (Visor, Memoria, Compartir) y menú «+» de la caja (adjuntar, imagen, video).
  function setPop(btn, menu, open) {
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  }
  const moreBtn = $("mg-more-btn"), moreMenu = $("mg-more-menu"), plusBtn = $("mg-plus"), plusMenu = $("mg-plus-menu");
  moreBtn.addEventListener("click", e => { e.stopPropagation(); setPop(plusBtn, plusMenu, false); setPop(moreBtn, moreMenu, moreMenu.hidden); });
  moreMenu.addEventListener("click", () => setPop(moreBtn, moreMenu, false));
  plusBtn.addEventListener("click", e => {
    e.stopPropagation();
    setPop(moreBtn, moreMenu, false);
    if (plusMenu.hidden) {
      // La calidad de imagen (Normal/HD) vive junto a «Crear imagen».
      const q = $("mgm-q");
      if (q && q.parentNode !== plusMenu) plusMenu.insertBefore(q, plusMenu.querySelector('[data-plus="video"]'));
      // Imagen y video usan los botones de siempre (manguito-media.js); aquí solo se refleja si están disponibles.
      for (const [k, id, label] of [["image", "mgm-img", "Crear imagen"], ["video", "mgm-vid", "Crear video"]]) {
        const it = plusMenu.querySelector('[data-plus="' + k + '"]'), src = $(id);
        it.hidden = !src;
        if (src) { it.disabled = src.disabled; it.title = src.title || ""; it.querySelector("span").textContent = src.disabled ? label + " (no disponible ahora)" : label; }
      }
    }
    setPop(plusBtn, plusMenu, plusMenu.hidden);
  });
  plusMenu.addEventListener("click", e => {
    const it = e.target.closest("[data-plus]");
    if (!it || it.disabled) return;
    setPop(plusBtn, plusMenu, false);
    const k = it.dataset.plus;
    if (k === "file") $("mg-file").click();
    else if (k === "web") { setWeb(!state.web); if (state.web) input.focus(); }
    else if (k === "image" || k === "video") { const src = $(k === "image" ? "mgm-img" : "mgm-vid"); if (src && !src.disabled) src.click(); }
  });
  document.addEventListener("click", e => {
    if (!moreMenu.hidden && !e.target.closest(".mg-more-wrap")) setPop(moreBtn, moreMenu, false);
    if (!plusMenu.hidden && !e.target.closest("#mg-plus, #mg-plus-menu")) setPop(plusBtn, plusMenu, false);
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape") { setPop(moreBtn, moreMenu, false); setPop(plusBtn, plusMenu, false); } });

  // 🌐 Buscar en internet: para el próximo mensaje (si hace falta, Manguito también busca solo).
  function setWeb(on) {
    state.web = !!on && state.webPrice > 0;
    $("mg-web").hidden = !state.web;
    plusMenu.querySelector('[data-plus="web"]').setAttribute("aria-checked", String(state.web));
  }
  $("mg-web").addEventListener("click", () => setWeb(false));
  function setWebPrice(v) {
    state.webPrice = Number(v) || 0;
    const it = plusMenu.querySelector('[data-plus="web"]');
    it.hidden = !(state.webPrice > 0);
    it.title = `S/ ${state.webPrice.toFixed(2)} por búsqueda. Si no encuentra nada, no se cobra.`;
    it.querySelector("span").innerHTML = `Buscar en internet <small>S/ ${state.webPrice.toFixed(2)}</small>`;
  }

  function setStreaming(on) {
    state.streaming = on;
    markLast();
    $("mg-send").hidden = on;
    $("mg-stop").hidden = !on;
    updateSend();
  }
  // ── Una respuesta ──
  // El servidor la termina aunque aquí se recargue, se cambie de app o se corte el
  // internet: cada pedido lleva un id (rid) y con él se retoma lo que falta.
  const newRid = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");
  /** Espera, pero despierta antes si vuelve el internet, si vuelve a la página o si se detiene. */
  const pause = (ms, signal) => new Promise(z => {
    const go = () => {
      clearTimeout(t); removeEventListener("online", go); document.removeEventListener("visibilitychange", go);
      signal.removeEventListener("abort", go); z();
    };
    const t = setTimeout(go, ms);
    addEventListener("online", go); document.addEventListener("visibilitychange", go); signal.addEventListener("abort", go);
  });
  const QUIET_MS = 45000; // el servidor da señales cada 15 s: más callado que esto = conexión muerta

  $("mg-stop").addEventListener("click", () => {
    const run = state.run;
    if (!run) return;
    run.stopped = true;
    api("/chat/stop", { ...jsonBody("POST", { rid: run.rid }), keepalive: true }).catch(() => {});
    run.controller.abort();
  });

  /** Cambia de chat sin cortar la respuesta: sigue escribiéndose y queda guardada en su chat. */
  function leaveRun() {
    const run = state.run;
    if (!run) return;
    run.left = true; state.run = null; // no se corta la conexión: así el pedido llega aunque recién salga
    state.streamText = "";
    setStreaming(false);
  }

  function startRun(rid, msg, over) {
    const reply = over || assistantMessageEl({ text: "", typing: true });
    if (over) setAssistant(reply, msg); else $("mg-messages").appendChild(reply);
    scrollToEnd(true);
    let frame = 0, lastLive = 0;
    const run = state.run = { rid, msg, reply, controller: new AbortController(), stopped: false, left: false, final: false };
    run.paint = () => {
      frame = 0;
      if (run.left) return;
      setAssistant(reply, msg); scrollToEnd(false);
      if (!run.final && msg.text) window.MangoVoz.answer(msg.text);
      if (state.mode === "code" && !run.final) { state.streamText = msg.text; const t = Date.now(); if (t - lastLive > 300) { lastLive = t; refreshFiles(); } }
    };
    run.schedule = () => { if (!frame && !run.left) frame = requestAnimationFrame(run.paint); };
    run.cancel = () => { if (frame) cancelAnimationFrame(frame); frame = 0; };
    setStreaming(true);
    return run;
  }

  /** Ya se sabe en qué chat va (uno nuevo recién recibe su número). */
  function setRunConversation(id, title) {
    if (state.convId || !id) return;
    state.convId = id;
    try { localStorage.setItem("mg_conv", String(id)); } catch { /* sin storage */ }
    loadConversations();
    $("mg-title").textContent = (title || "Imagen").slice(0, 60);
    $("mg-share").hidden = false;
    $("mg-chatmem-btn").hidden = false;
  }

  /** Se perdió la conexión (o recargó): pregunta por la respuesta hasta que termine. */
  async function followRun(run, title) {
    const { msg } = run;
    for (let fails = 0; !run.left && !run.stopped;) {
      let r;
      try { r = await api(`/chat/run/${run.rid}?from=${msg.text.length}`, { signal: run.controller.signal }); }
      catch (err) {
        if (run.left || run.stopped) return;
        if (err.status && err.status < 500) throw err;
        fails++;
        msg.wait = "Sin conexión. Apenas vuelva tu internet, sigo aquí mismo.";
        run.schedule();
        await pause(Math.min(6000, 1500 * fails), run.controller.signal);
        continue;
      }
      if (run.left || run.stopped) return;
      fails = 0; msg.wait = "";
      if (!r.found) {
        if (run.got) { run.reload = true; return; } // terminó hace rato: está guardada en el chat
        throw new Error("No se pudo enviar tu mensaje. Revisa tu internet y vuelve a intentar.");
      }
      run.got = true;
      setRunConversation(r.conversationId, title);
      msg.queued = r.queued; msg.web = r.searching;
      if (r.label) msg.label = r.label;
      if (r.text) { msg.text += r.text; msg.typing = false; }
      if (!r.active) {
        msg.typing = false; msg.queued = false; msg.status = r.status || "ok"; endMsg(run, r);
        if (r.status === "error") msg.error = r.message;
        return;
      }
      run.schedule();
      await pause(1200, run.controller.signal);
    }
  }

  function endMsg(run, r) {
    const { msg } = run;
    msg.id = r.messageId || undefined; msg.cost = r.cost; msg.sources = r.sources || []; msg.versions = r.versions || 1; msg.version = r.version || 0;
    // Con datos de internet nunca se crea una imagen sola: se deja el texto listo para pegar.
    if (msg.sources.length) msg.text = msg.text.replace(/\[\[crear-(imagen|video)\]\]\s*/g, "🎨 Para crearlo, toca «+» y pega: ");
    if (r.userId) { const us = $("mg-messages").querySelectorAll(".mg-msg.user"); if (us.length) us[us.length - 1].dataset.id = r.userId; }
  }

  /** Detenida: lo que quedó guardado (hasta dónde llegó, su costo y con qué número). */
  async function settle(run) {
    const { msg, reply } = run;
    for (let i = 0; i < 8; i++) {
      await new Promise(z => setTimeout(z, 350));
      if (state.streaming || !reply.isConnected) return;
      let r; try { r = await api(`/chat/run/${run.rid}?from=0`); } catch { continue; }
      if (!r.found) return;
      if (r.active) continue;
      if (state.streaming || !reply.isConnected) return;
      if (run.old && !(r.text || "").trim()) setAssistant(reply, run.old);
      else { msg.text = r.text || msg.text; msg.status = r.status || "stopped"; if (r.label) msg.label = r.label; endMsg(run, r); setAssistant(reply, msg); }
      markLast();
      return;
    }
  }

  async function readRun(run, payload, title) {
    const { msg } = run;
    const res = await fetch(API + "/chat", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, rid: run.rid }),
      signal: run.controller.signal,
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      const err = new Error(d.message || "No se pudo enviar. Intenta de nuevo.");
      err.code = d.code || ""; err.status = res.status;
      throw err;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "", last = Date.now(), ended = false;
    const watch = setInterval(() => { if (Date.now() - last > QUIET_MS) reader.cancel().catch(() => {}); }, 5000);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        last = Date.now();
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!line.trim() || run.left) continue;
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === "start") { run.got = true; setRunConversation(ev.conversationId, title); } // el servidor ya lo tiene
          else if (ev.type === "meta") { msg.label = ev.label; msg.queued = false; setRunConversation(ev.conversationId, title); run.schedule(); }
          else if (ev.type === "queued") { msg.queued = true; run.schedule(); }
          else if (ev.type === "web") { msg.web = true; run.schedule(); }
          else if (ev.type === "text") { msg.text += ev.text; msg.typing = false; msg.queued = false; msg.web = false; run.schedule(); }
          else if (ev.type === "done") {
            ended = true;
            msg.typing = false; msg.queued = false; msg.status = ev.status; endMsg(run, ev);
            if (ev.status === "error") msg.error = ev.message;
          }
        }
      }
    } finally { clearInterval(watch); }
    return ended;
  }

  /** payload = pedido nuevo · null = retomar uno en curso (run.rid). */
  async function playRun(run, payload, title) {
    const { msg } = run;
    try {
      let ended = false;
      if (payload) {
        try { ended = await readRun(run, payload, title); }
        catch (err) { if (run.left || run.stopped || (err.status && err.code !== "running")) throw err; }
      }
      if (!ended && !run.left && !run.stopped) await followRun(run, title);
    } catch (err) {
      if (err.code === "answered") run.reload = true; // ya tenía respuesta (otra pestaña)
      else if (!run.left && !run.stopped) { msg.status = "error"; msg.error = err.message; msg.code = err.code || ""; }
    }
    if (run.left) return; // está mirando otro chat; esta quedó guardada en el suyo
    msg.typing = false; msg.live = false; msg.queued = false; msg.wait = ""; msg.web = false;
    if (run.stopped) msg.status = "stopped";
    if (msg.status === "error") {
      msg.retry = !/^(no_balance|no_access|images_only)$/.test(msg.code || "");
      run.reply._payload = payload || { conversationId: state.convId };
    }
    run.final = true;
    run.cancel();
    state.run = null;
    state.streamText = "";
    // «Otra respuesta» que no salió: vuelve la que había. Detenida: el servidor guardó hasta donde llegó.
    if (run.old && msg.status === "error") { setAssistant(run.reply, run.old); toast(msg.error); }
    else run.paint();
    setStreaming(false);
    if (run.stopped) settle(run);
    refreshFiles(true);
    loadConversations();
    refreshMeter();
    window.MangoVoz.answerEnd(msg);
    if (run.reload && state.convId) { openConversation(state.convId); return; }
    if (msg.status === "ok" && run.creates && window.MangoMedia && window.MangoMedia.fromAnswer) window.MangoMedia.fromAnswer(msg.text, title);
  }

  /** Otra versión de la última respuesta, encima de la que hay. */
  async function otherAnswer(el) {
    if (state.streaming || !el.dataset.id) return;
    const rid = newRid(), old = el._m;
    const run = startRun(rid, { text: "", typing: true, live: true, label: "", status: "ok", id: old.id }, el);
    run.old = old; run.creates = false; run.got = false;
    await playRun(run, { conversationId: state.convId, regen: Number(el.dataset.id), text: "", fast: fastActive() || undefined }, "");
  }

  async function showVersion(el, i) {
    if (state.streaming || el._busy) return;
    el._busy = true;
    try {
      setAssistant(el, await api(`/conversations/${state.convId}/messages/${el.dataset.id}/version`, jsonBody("POST", { index: i })));
      markLast(); refreshFiles();
    } catch (err) { toast(err.message); }
    el._busy = false;
  }

  /** Editar el último mensaje: la burbuja se vuelve un cuadro; al enviar, se responde de nuevo. */
  function editMessage(el) {
    if (state.streaming || el.querySelector(".mg-edit")) return;
    const reply = el.nextElementSibling, box = document.createElement("form");
    box.className = "mg-edit";
    box.innerHTML = '<textarea rows="1" maxlength="100000" aria-label="Edita tu mensaje"></textarea><div><button type="button" class="mg-edit-no">Cancelar</button><button type="submit" class="mg-edit-ok">Enviar</button></div>';
    const ta = box.querySelector("textarea");
    const fit = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 260) + "px"; };
    const close = () => { box.remove(); el.classList.remove("editing"); if (reply) reply.classList.remove("mg-dim"); };
    el.classList.add("editing"); el.appendChild(box);
    if (reply) reply.classList.add("mg-dim");
    ta.value = el._raw; fit(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.addEventListener("input", fit);
    ta.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.stopPropagation(); close(); }
      else if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(hover: hover)").matches) { e.preventDefault(); box.requestSubmit(); }
    });
    box.querySelector(".mg-edit-no").addEventListener("click", close);
    box.addEventListener("submit", e => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text || state.streaming) return;
      if (text === el._raw.trim()) { close(); return; }
      close();
      el._raw = text;
      el.querySelector(".mg-bubble").textContent = text;
      while (el.nextElementSibling) el.nextElementSibling.remove();
      sendRun({ conversationId: state.convId, edit: Number(el.dataset.id), text, fast: fastActive() || undefined }, text);
    });
  }

  function sendRun(payload, title) {
    const rid = newRid();
    try { sessionStorage.setItem("mg_rid", rid); } catch { /* sin storage */ }
    const run = startRun(rid, { text: "", typing: true, live: true, label: "", status: "ok" });
    run.creates = true; run.got = false;
    return playRun(run, payload, title);
  }

  /** Abrió el chat y su respuesta todavía se está escribiendo. */
  function resumeRun(rid, list, replacing) {
    const els = $("mg-messages").querySelectorAll(".mg-msg.assistant"), over = replacing ? els[els.length - 1] : null, old = over && over._m;
    const run = startRun(rid, { text: "", typing: true, live: true, label: "", status: "ok" }, over);
    if (old) run.old = old;
    // Si pidió una imagen, la crea solo la pestaña que lo envió (no dos a la vez).
    try { run.creates = sessionStorage.getItem("mg_rid") === rid; } catch { run.creates = false; }
    run.got = true;
    const user = [...list].reverse().find(m => m.role === "user");
    playRun(run, null, user ? user.text : "");
  }

  $("mg-messages").addEventListener("click", e => {
    const b = e.target.closest("[data-retry]");
    if (!b || state.streaming) return;
    const el = b.closest(".mg-msg"), payload = el._payload || { conversationId: state.convId };
    el.remove();
    sendRun({ ...payload, conversationId: state.convId, retry: true, voice: undefined, fast: fastActive() || undefined }, payload.text || "");
  });

  $("mg-composer").addEventListener("submit", e => {
    e.preventDefault();
    window.MangoVoz.stopDictation();
    if (state.streaming) return;
    const text = input.value.trim();
    const ready = state.pending.filter(p => !p.loading && (p.id || (p.frames && p.frames.length)));
    if (!text && !ready.length) return;
    // Pide una imagen o un video: se crea directo (ChatGPT / Gemini), sin pasar por el chat.
    if (!state.web && window.MangoMedia && window.MangoMedia.intercept && window.MangoMedia.intercept(text)) return;

    const imgs = ready.filter(p => p.kind === "image");
    const images = imgs.map(p => p.id);
    const docs = ready.filter(p => p.kind === "doc").map(p => p.id);
    const pdfs = ready.filter(p => p.kind === "doc" && p.pages && p.pages.length).map(p => ({ doc: p.id, pages: p.pages }));
    const vid = ready.find(p => p.kind === "video");
    const video = vid ? { name: vid.name, bytes: vid.bytes, duration: vid.duration, frames: vid.frames } : null;
    const shownFiles = ready.filter(p => p.kind !== "image").map(p => p.kind === "video"
      ? { kind: "video", name: p.name, duration: p.duration, thumb: p.url }
      : { kind: p.docKind, name: p.name, bytes: p.bytes });
    $("mg-hello").hidden = true;
    $("mg-messages").appendChild(userMessageEl({ text, images: imgs.map(p => p.url), files: shownFiles }));
    input.value = ""; autosize();
    state.pending = []; renderThumbs();
    const web = state.web || undefined;
    setWeb(false);
    sendRun({ web, voice: window.MangoVoz.active() || undefined, conversationId: state.convId, text, images, docs, pdfs, video, mode: state.convId ? undefined : state.mode, fast: fastActive() || undefined }, text);
  });

  window.MangoVoz.bind({
    state, toast, input,
    stop: () => $("mg-stop").click(),
    /** Manos libres: manda lo que dijo como si lo hubiera escrito. */
    send(text) {
      if (state.streaming) return "";
      const draft = input.value, before = $("mg-messages").childElementCount;
      input.value = text; updateSend();
      if ($("mg-send").disabled) { input.value = draft; updateSend(); return ""; }
      $("mg-composer").requestSubmit();
      if (state.run) return "run";
      return $("mg-messages").childElementCount > before ? "media" : "";
    },
  });

  // ── Saldo: medidor de la barra lateral y avisos ──
  function barRow(label, used, limit, extra) {
    const p = pct(used, limit);
    return `<div class="mg-bar-row" title="${esc(extra || "")}"><span>${label}</span><div class="mg-bar"><i class="${p >= 85 ? "high" : p >= 60 ? "mid" : ""}" data-w="${p}"></i></div><span>${p}%</span></div>`;
  }

  function renderMeter(m) {
    state.meter = m;
    const el = $("mg-meter");
    let html = "", name = "";
    if (m && m.credits) {
      const c = m.credits;
      name = "Créditos";
      // Barra suave con el % de saldo (desde la última recarga); el monto, al tocarla.
      const p = typeof c.pct === "number" ? c.pct : (c.balance > 0 ? 100 : 0);
      const warn = c.balance <= 0.003 ? `<div class="mg-meter-note warn">Sin créditos</div>` : "";
      html +=
        `<button type="button" class="mg-saldo" title="Saldo: ${usd(c.balance)}" aria-label="Saldo ${p}%: ${usd(c.balance)}">` +
        `<span class="mg-saldo-head"><b>Saldo</b><span class="mg-saldo-pct">${p}%</span></span>` +
        `<span class="mg-saldo-bar"><i class="${p <= 15 ? "low" : ""}" data-w="${p}"></i></span>` +
        `<span class="mg-saldo-amt" hidden>${usd(c.balance)}</span></button>` + warn;
    }
    if (m && !m.credits && m.free) {
      name = "Acceso de prueba";
      html += `<div class="mg-meter-head"><b>Acceso de prueba</b><span></span></div><div class="mg-bars">${barRow("Mes", m.free.monthPct, 100)}</div>`;
    }
    if (m && m.images && (m.images.left || m.images.only)) html += `<div class="mg-meter-head"><b>🎨 Imágenes</b><span>${m.images.left}</span></div>`;
    if (m && m.images && m.images.only) html = `<div class="mg-meter-head"><b>🎨 Imágenes</b><span>${m.images.left}</span></div>`;
    el.innerHTML = html;
    applyWidths(el);
    el.hidden = !html;
    const ts = $("mg-top-saldo");
    const im = m && m.images, only = !!(im && im.only);
    if (ts) {
      ts.hidden = !(m && (m.credits || only));
      ts.querySelector("small").textContent = only ? "Imágenes" : "Saldo";
      ts.title = only ? "Imágenes que te quedan" : "Tu saldo de créditos";
      if (m && (m.credits || only)) $("mg-top-saldo-amt").textContent = only ? "🎨 " + im.left : usd(m.credits.balance);
    }
    if (only) { name = "Paquete de imágenes"; if (state.mode === "code") applyMode("chat"); }
    if (window.MangoPacks) window.MangoPacks.paint();
    $("mg-plan-name").textContent = name || "Sin créditos";
    renderBanner();
    updateSend();
  }

  let refreshTimer = null;
  function renderBanner() {
    const m = state.meter;
    const b = $("mg-banner");
    const foot = $("mg-foot");
    const FOOT = "Manguito Pro puede equivocarse. Revisa la información importante.";
    foot.textContent = FOOT; foot.classList.remove("warn");
    clearTimeout(refreshTimer);
    if (!m || state.view !== "chat") { b.hidden = true; return; }
    const canBuy = state.store && state.store.enabled;
    let text = "", cls = "", btn = "";
    if (!m.canChat && m.images && m.images.only) {
      if (m.images.left < 1) { text = "Se te acabaron las imágenes."; cls = "block"; btn = canBuy ? "Comprar imágenes" : ""; }
    } else if (!m.canChat && m.block) {
      text = m.block.message; cls = "block";
      if (canBuy && m.block.code !== "free_limit") btn = m.block.code === "no_access" ? "Ver paquetes" : "Recargar";
      refreshTimer = setTimeout(refreshMeter, 60e3); // se revisa solo cada minuto
    } else if (m.credits && m.source === "credits" && m.credits.estMessages <= 20) {
      text = `Te queda poco saldo${typeof m.credits.pct === "number" ? ` (${m.credits.pct}%)` : ""}.` + (state.keyUser ? " Pídele a quien te dio tu key que te recargue." : ""); if (canBuy) btn = "Recargar";
    } else if (m.free && m.source === "free" && typeof m.free.burstLeft === "number" && m.free.burstLeft <= 5) {
      foot.textContent = `☕ Te ${m.free.burstLeft === 1 ? "queda 1 mensaje" : `quedan ${m.free.burstLeft} mensajes`} antes de una pausa de 1 hora.`;
      foot.classList.add("warn");
    }
    b.hidden = !text;
    b.className = "mg-banner" + (cls ? " " + cls : "");
    b.innerHTML = text ? `<span>${esc(text)}</span>${btn ? `<button type="button" ${btn === "Comprar imágenes" ? "data-open-images" : "data-open-plans"}>${btn}</button>` : ""}` : "";
  }

  async function refreshMeter() {
    try { renderMeter(await api("/meter")); } catch { /* sin red */ }
  }

  $("mg-meter").addEventListener("click", openUsage);

  function usageLine(label, used, limit, note) {
    const p = pct(used, limit);
    return `<div class="mg-usage-line"><div><b>${label}</b><span>${p}% usado</span></div>` +
      `<div class="mg-bar"><i class="${p >= 85 ? "high" : p >= 60 ? "mid" : ""}" data-w="${p}"></i></div><small>${note}</small></div>`;
  }

  function openUsage() {
    closeSide();
    const m = state.meter;
    if (!m) return;
    let html = `<h2 id="mg-modal-title">Mi saldo</h2><p class="mg-muted">Así vas con tu Manguito Pro. ${m.images && m.images.only ? "Crear o corregir una imagen descuenta 1." : "Las respuestas difíciles (Opus) gastan más que las simples."}</p>`;
    if (m.credits) {
      const c = m.credits;
      html += `<div class="mg-usage-block"><h3>Créditos</h3><div class="mg-meter-big">${usd(c.balance)}</div>` +
        `<p class="mg-muted mg-m0">En las últimas 24 h gastaste ${usd(c.spent24h)}` +
        (c.hoursLeft !== null ? `: a ese ritmo te duran ~${c.hoursLeft < 1 ? "menos de 1 hora" : Math.round(c.hoursLeft) + " horas"}.` : ".") +
        ` Los créditos no tienen límite de tiempo.</p></div>`;
    }
    if (m.images && (m.images.left || m.images.bought)) html += `<div class="mg-usage-block"><h3>🎨 Imágenes</h3><div class="mg-meter-big">${m.images.left}</div><p class="mg-muted mg-m0">De tu paquete, para crear o corregir. No vencen.</p></div>`;
    if (m.free) html += `<div class="mg-usage-block"><h3>Acceso de prueba</h3>${usageLine("Este mes", m.free.monthPct, 100, "Se renueva el 1 del próximo mes.")}</div>`;
    if (!m.canChat && m.block && !(m.images && m.images.only)) html += `<p class="mg-err">${esc(m.block.message)}</p>`;
    const canBuy = state.store && state.store.enabled;
    html += `<div class="mg-modal-actions">${canBuy ? `<button class="mg-btn-ghost" type="button" data-open-plans>Recargar créditos</button>` : ""}<button class="mg-btn-solid" type="button" data-close>Listo</button></div>`;
    const body = openModal(html);
    applyWidths(body);
    body.querySelector("[data-close]").addEventListener("click", closeModal);
    const op = body.querySelector("[data-open-plans]");
    if (op) op.addEventListener("click", () => { closeModal(); showPlans(true); });
  }

  // ── Planes y compra ──
  function renderPlans() {
    window.MangoPortada.render($("mg-plan-grid"), { store: state.store, authed: state.authed, allowed: state.allowed, lapsed: state.lapsed, sinSaldo: state.sinSaldo, soles, usd });
  }

  function showPlans(withBack) {
    document.body.classList.toggle("mg-guest", !state.allowed);
    renderPlans();
    $("mg-plans-back").hidden = !(withBack && state.allowed);
    showView("plans");
    closeSide();
  }
  $("mg-plans-back").addEventListener("click", () => { showView("chat"); if (location.hash === "#planes") history.replaceState(null, "", location.pathname); });

  $("mg-plan-grid").addEventListener("click", e => {
    if (e.target.closest("[data-otro]")) { // entró con el correo equivocado
      try { sessionStorage.setItem("mg_otro", "1"); } catch { /* sin storage */ }
      api("/api/store/auth/logout", jsonBody("POST", {})).catch(() => {}).then(() => location.assign("/manguito/"));
      return;
    }
    const b = e.target.closest("[data-buy], [data-login]");
    if (!b) return;
    if (!b.dataset.buy) { location.assign("/manguito/"); return; } // «Entrar» va al chat
    const pack = Number((document.querySelector('input[name="mg-pack"]:checked') || {}).value || 0);
    startCheckout("credits", pack);
  });

  let pollTimer = null, countdownTimer = null;
  function stopPay() { clearInterval(pollTimer); pollTimer = null; if (countdownTimer) countdownTimer.stop(); countdownTimer = null; }

  /** Sin sesión: solo el correo. La compra queda en esa cuenta y para usarla se entra con él. */
  function askEmail(kind, pack, o, error) {
    const p = ((kind === "images" ? state.store.imagePacks : state.store.packs) || [])[pack];
    if (!p) return;
    window.MangoCorreo.open({
      openModal, onClose: stopPay, esc, error, email: o && o.email, price: soles(p.priceSoles),
      label: kind === "images" ? `Manguito Pro · ${p.images} imágenes` : "Manguito Pro · Saldo",
      onEmail: email => startCheckout(kind, pack, { ...(o || {}), email, confirmado: true }),
      onLogin() { // vuelve a elegir su saldo, ya dentro de su cuenta
        try { sessionStorage.setItem("mg_return", "/manguito/#planes"); } catch { /* sin storage */ }
        location.assign("/#manguito");
      },
    });
  }

  /** kind «credits» o «images» (o = { n: cuántas imágenes, onPaid: seguir con el pedido pendiente, email: compra sin sesión }). */
  async function startCheckout(kind, pack, o) {
    stopPay();
    const guest = !state.authed && o && o.confirmado ? o.email : "";
    if (!state.authed && !guest) { askEmail(kind, pack, o); return; }
    openModal(`<h2 id="mg-modal-title">Preparando tu pago…</h2><div class="mg-pay-wait"><span class="mg-spin"></span></div>`, stopPay);
    let order;
    try { order = guest ? await api("/api/store/guest/checkout", jsonBody("POST", { email: guest, ai: { kind, pack } })) : await api("/buy", jsonBody("POST", { kind, pack })); }
    catch (err) {
      if (guest) {
        if (err.data && err.data.hasSession && await enterApp()) { startCheckout(kind, pack, o); return; } // entró en otra pestaña
        askEmail(kind, pack, o, err.status ? err.message : "Revisa tu conexión y toca «Pagar» otra vez.");
        return;
      }
      const body = openModal(`<h2 id="mg-modal-title">No se pudo crear el pago</h2><p class="mg-err">${esc(err.message)}</p>
        <div class="mg-modal-actions"><button class="mg-btn-solid" type="button" data-retry>Intentar de nuevo</button></div>`, stopPay);
      body.querySelector("[data-retry]").addEventListener("click", () => startCheckout(kind, pack, o));
      return;
    }
    let yape = null;
    try {
      const { methods } = await api("/api/store/payment-methods");
      yape = (methods || []).find(m => String(m.name).toLowerCase().includes("yape")) || null;
    } catch { /* sin QR, igual se puede pagar */ }
    const qr = yape && yape.imageUrl && /^\/[^/]/.test(yape.imageUrl) ? `<img class="mg-pay-qr" src="${esc(yape.imageUrl)}" alt="QR de Yape">` : "";
    const what = kind === "images" ? `${o && o.n} imágenes` : "Créditos";
    const body = openModal(`
      <h2 id="mg-modal-title">Paga con Yape · ${what}</h2>
      <p class="mg-muted">Yapea <b>exactamente</b> este monto (con los céntimos) y se activa solo:</p>
      <div class="mg-pay-amount"><b>S/ ${esc(order.amount)}</b><button class="mg-mini" type="button" data-copy-amount>Copiar</button></div>
      ${qr}
      ${yape && yape.description ? `<div class="mg-pay-info">${esc(yape.description)}</div>` : ""}
      <div class="mg-pay-wait"><span class="mg-spin"></span><span id="mg-pay-text">Esperando tu pago…</span></div>
      <p class="mg-muted mg-center mg-small">⏱ Este monto vence en <b id="mg-pay-left">5:00</b> · <a href="/soporte">¿Problemas con el pago?</a></p>`, stopPay);
    body.querySelector("[data-copy-amount]").addEventListener("click", () => copyText(order.amount, "✓ Monto copiado"));
    // Vencimiento real (lo manda el servidor). Al llegar a 0 se confirma con él:
    // si el pago llegó justo antes gana el pago; si no, «Pago cancelado» + reiniciar.
    let last = null;
    const status = async () => (last = guest ? await api("/api/store/guest/status", jsonBody("POST", { gid: order.gid, token: order.token })) : await api("/buy/" + encodeURIComponent(order.orderName)));
    const paid = () => onPaid(kind, o, guest ? { email: guest, dentro: !!(last && last.loggedIn) } : null);
    const check = async () => {
      const st = await status();
      return { paid: !!st.paid, expired: !!st.payExpired, expiresInMs: st.expiresInMs };
    };
    const showExpired = () => {
      stopPay();
      const eb = openModal(`<div class="mg-paid mg-expired"><div class="big">⏰</div>
        <h2 id="mg-modal-title">Pago cancelado por tiempo de espera</h2>
        <p class="mg-pay-old"><s>S/ ${esc(order.amount)}</s></p>
        <p class="mg-muted">Este monto ya no es válido. Si ya yapeaste, <a href="/soporte">escríbenos con tu comprobante</a>.</p>
        <button class="mg-btn-solid mg-btn-block" type="button" data-again>🔄 Reiniciar pago</button>
        <button class="mg-btn-ghost mg-btn-block" type="button" data-close>Cerrar</button></div>`, stopPay);
      eb.querySelector("[data-again]").addEventListener("click", () => startCheckout(kind, pack, o));
      eb.querySelector("[data-close]").addEventListener("click", closeModal);
    };
    const watcher = window.PayExpiry.watch({
      expiresInMs: order.expiresInMs,
      onTick(ms) {
        const el = $("mg-pay-left");
        if (el) el.textContent = window.PayExpiry.fmt(ms);
      },
      check,
      onPaid() { stopPay(); paid(); },
      onExpired: showExpired,
    });
    countdownTimer = { stop: () => watcher.stop() };
    const started = Date.now();
    pollTimer = setInterval(async () => {
      if (Date.now() - started > POLL_MAX_MS) { stopPay(); return; }
      try {
        const st = await status();
        if (st.paid) { stopPay(); paid(); }
      } catch { /* red momentánea */ }
    }, POLL_MS);
  }

  let paidShown = false;
  async function onPaid(kind, o, g) {
    if (paidShown) return;           // el reloj y el sondeo pueden confirmar a la vez
    paidShown = true; setTimeout(() => { paidShown = false; }, 3000);
    // Compró sin sesión con un correo que ya tenía cuenta: para usarlo entra con ese correo.
    if (g && !g.dentro) {
      const b = openModal(`<div class="mg-paid"><div class="big">🥭</div><h2 id="mg-modal-title">¡Pago confirmado!</h2>
        <p class="mg-muted">Para usarlo, inicia sesión con <b>${esc(g.email)}</b>. También te lo enviamos a ese correo.</p>
        <button class="mg-btn-solid" type="button" data-in>Iniciar sesión</button></div>`);
      b.querySelector("[data-in]").addEventListener("click", () => location.assign("/manguito/"));
      return;
    }
    const vuelve = g ? ` Para volver otro día, inicia sesión con <b>${esc(g.email)}</b>.` : "";
    if (kind === "images") {
      const again = o && o.onPaid;
      const b = openModal(`<div class="mg-paid"><div class="big">🎨</div><h2 id="mg-modal-title">¡Pago confirmado!</h2>
        <p class="mg-muted">Ya tienes ${o ? esc(o.n) + " imágenes más" : "tus imágenes"}. ${again ? "Seguimos con tu pedido." : "Describe lo que quieres ver."}${vuelve}</p>
        <button class="mg-btn-solid" type="button" data-go>${again ? "Crear mi imagen" : "Empezar"}</button></div>`);
      const ready = enterApp();
      if (location.hash === "#planes") history.replaceState(null, "", location.pathname);
      b.querySelector("[data-go]").addEventListener("click", async () => { closeModal(); await ready; if (state.view !== "chat" && state.allowed) showView("chat"); if (again) again(); else input.focus(); });
      return;
    }
    const body = openModal(`<div class="mg-paid"><div class="big">🥭</div><h2 id="mg-modal-title">¡Pago confirmado!</h2>
      <p class="mg-muted">Tus créditos ya están cargados. ¡A conversar!${vuelve}</p>
      <button class="mg-btn-solid" type="button" data-go>Empezar</button></div>`);
    body.querySelector("[data-go]").addEventListener("click", closeModal);
    if (location.hash === "#planes") history.replaceState(null, "", location.pathname);
    await enterApp();
  }

  // ── Memoria («cerebro») ──
  async function openMemory() {
    const body = openModal(`<h2 id="mg-modal-title">🧠 Lo que recuerdo de ti</h2>
      <p class="mg-muted">Lo armo solo con tus conversaciones para ayudarte mejor. Nunca guardo contraseñas, PIN ni códigos.</p>
      <div class="mg-mem-text" id="mg-mem-text">Cargando…</div>
      <div class="mg-modal-actions"><button class="mg-btn-ghost" type="button" id="mg-mem-clear" hidden>Borrar memoria</button><button class="mg-btn-solid" type="button" data-close>Cerrar</button></div>`);
    body.querySelector("[data-close]").addEventListener("click", closeModal);
    try {
      const { memory } = await api("/memory");
      $("mg-mem-text").textContent = memory || "Todavía no recuerdo nada de ti. Mientras más conversemos, mejor te conoceré 🥭";
      $("mg-mem-clear").hidden = !memory;
    } catch (err) { $("mg-mem-text").textContent = err.message; }
    $("mg-mem-clear").addEventListener("click", async () => {
      if (!confirm("¿Borrar todo lo que Manguito recuerda de ti?")) return;
      try { await api("/memory", { method: "DELETE" }); $("mg-mem-text").textContent = "Listo, empecé de cero."; $("mg-mem-clear").hidden = true; }
      catch (err) { toast(err.message); }
    });
  }

  // ── Memoria de ESTE chat (solo lectura) + «Compactar ahora» ──
  const memAgo = iso => {
    const t = Date.parse(String(iso || "").replace(" ", "T") + "Z");
    if (!isFinite(t)) return "";
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    return m < 1 ? "hace un momento" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
  };
  async function openChatMemory() {
    if (!state.convId) { toast("Primero escribe algo en este chat."); return; }
    const cid = state.convId;
    const body = openModal(`<h2 id="mg-modal-title">🧠 Memoria de este chat</h2>
      <p class="mg-muted">Es lo que Manguito recuerda de esta conversación; con esto (y los últimos mensajes) responde sin releer todo y gasta menos. Solo lectura.</p>
      <div class="mg-cmem-meta" id="mg-cmem-meta"></div>
      <div class="mg-mem-text" id="mg-cmem-text">Cargando…</div>
      <details class="mg-cmem-files" id="mg-cmem-files" hidden><summary id="mg-cmem-files-n"></summary><ul id="mg-cmem-files-ul"></ul></details>
      <p class="mg-err" id="mg-cmem-err"></p>
      <div class="mg-modal-actions"><button class="mg-btn-ghost" type="button" id="mg-cmem-compact">Compactar ahora</button><button class="mg-btn-solid" type="button" data-close>Cerrar</button></div>`);
    body.querySelector("[data-close]").addEventListener("click", closeModal);
    const show = v => {
      $("mg-cmem-text").textContent = v.memory || "Todavía no hay memoria: se arma sola después de la primera respuesta 🥭";
      const bits = [];
      if (v.memory) bits.push(`~${v.tokens} tokens`);
      if (v.updatedAt) bits.push("actualizada " + memAgo(v.updatedAt));
      $("mg-cmem-meta").innerHTML = bits.map(b => `<span>${esc(b)}</span>`).join("");
      const files = v.files || [];
      $("mg-cmem-files").hidden = !files.length;
      $("mg-cmem-files-n").textContent = `📁 ${files.length} archivo(s) guardados en el proyecto`;
      $("mg-cmem-files-ul").innerHTML = files.map(f => `<li>${esc(f.path)} · ${Number(f.lines) || 0} líneas</li>`).join("");
      $("mg-cmem-compact").disabled = !v.memory;
    };
    try { show(await api("/conversations/" + cid + "/memory")); }
    catch (err) { $("mg-cmem-text").textContent = err.message; $("mg-cmem-compact").disabled = true; }
    $("mg-cmem-compact").addEventListener("click", async e => {
      const b = e.currentTarget;
      b.disabled = true; b.textContent = "Compactando…"; $("mg-cmem-err").textContent = "";
      try {
        const v = await api("/conversations/" + cid + "/compact", jsonBody("POST", {}));
        show(v); toast("✓ Memoria compactada");
      } catch (err) { $("mg-cmem-err").textContent = err.message; }
      b.textContent = "Compactar ahora"; b.disabled = false;
    });
  }
  $("mg-chatmem-btn").addEventListener("click", openChatMemory);

  // ── Borrar todo el historial ──
  function openWipe() {
    const body = openModal(`<h2 id="mg-modal-title">🗑️ Borrar todo el historial</h2>
      <p class="mg-muted">Se borran <b>todas</b> tus conversaciones y sus imágenes. No se puede deshacer.</p>
      <label class="mg-check"><input type="checkbox" id="mg-wipe-mem"> También borrar lo que recuerdo de ti</label>
      <label class="mg-check"><input type="checkbox" id="mg-wipe-links"> También borrar mis links compartidos</label>
      <p class="mg-err" id="mg-wipe-err"></p>
      <div class="mg-modal-actions"><button class="mg-btn-ghost" type="button" data-close>Cancelar</button><button class="mg-btn-danger" type="button" data-go>Borrar todo</button></div>`);
    body.querySelector("[data-close]").addEventListener("click", closeModal);
    body.querySelector("[data-go]").addEventListener("click", async e => {
      e.target.disabled = true;
      try {
        await api("/conversations", jsonBody("DELETE", { memory: $("mg-wipe-mem").checked, shares: $("mg-wipe-links").checked }));
        closeModal();
        state.conversations = [];
        newConversation();
        toast("✓ Historial borrado");
      } catch (err) { $("mg-wipe-err").textContent = err.message; e.target.disabled = false; }
    });
  }

  // ── Compartir ──
  const shareUrl = token => location.origin + "/manguito/s/" + token;

  async function openShare(fromMsg) {
    if (!state.convId) { toast("Primero escribe algo para compartir."); return; }
    let data;
    try { data = await api("/conversations/" + state.convId); } catch (err) { toast(err.message); return; }
    const msgs = (data.messages || []).filter(m => (m.text || "").trim());
    if (!msgs.length) { toast("Esta conversación todavía está vacía."); return; }
    const preId = fromMsg && fromMsg.dataset.id ? Number(fromMsg.dataset.id) : null;
    const preText = fromMsg ? fromMsg._raw : null;
    const pre = preId || (preText ? (msgs.slice().reverse().find(m => m.text === preText) || {}).id : null);
    const body = openModal(`<h2 id="mg-modal-title">Compartir chat</h2>
      <p class="mg-muted">Se comparte una copia de cómo está ahora; lo que escribas después no aparece. Las imágenes no se comparten.</p>
      <label class="mg-field"><span>Título</span><input class="mg-input" id="mg-sh-title" maxlength="80" value="${esc(data.conversation.title || "Conversación")}"></label>
      <div class="mg-field"><span>¿Qué quieres compartir?</span><div class="mg-options">
        <label class="mg-option"><input type="radio" name="mg-sh-mode" value="all"${pre ? "" : " checked"}><span><b>Todo el chat</b><small>Tus preguntas y las respuestas.</small></span></label>
        <label class="mg-option"><input type="radio" name="mg-sh-mode" value="result"><span><b>Solo el resultado</b><small>Solo la última respuesta de Manguito.</small></span></label>
        <label class="mg-option"><input type="radio" name="mg-sh-mode" value="selected"${pre ? " checked" : ""}><span><b>Elegir mensajes</b><small>Marca lo que quieres mostrar.</small></span></label>
      </div>
      <div class="mg-pick-list" id="mg-sh-pick" ${pre ? "" : "hidden"}>${msgs.map(m => `<label class="mg-pick"><input type="checkbox" value="${m.id}"${m.id === pre ? " checked" : ""}><span><em>${m.role === "user" ? "Tú:" : "Manguito:"}</em>${esc(m.text.slice(0, 220))}</span></label>`).join("")}</div></div>
      <div class="mg-field"><span>¿Quién puede verlo?</span><div class="mg-options">
        <label class="mg-option"><input type="radio" name="mg-sh-vis" value="public" checked><span><b>Cualquiera con el link</b><small>Solo lectura. Para continuar el chat necesitan su cuenta.</small></span></label>
        <label class="mg-option"><input type="radio" name="mg-sh-vis" value="private"><span><b>Solo con contraseña</b><small>Tú eliges la contraseña y se la pasas a quien quieras.</small></span></label>
      </div></div>
      <label class="mg-field" id="mg-sh-pass-wrap" hidden><span>Contraseña (mínimo 4 caracteres)</span><input class="mg-input" id="mg-sh-pass" type="text" maxlength="64" autocomplete="off"></label>
      <p class="mg-err" id="mg-sh-err"></p>
      <div class="mg-modal-actions"><button class="mg-btn-ghost" type="button" data-close>Cancelar</button><button class="mg-btn-solid" type="button" data-go>Crear link</button></div>`);
    body.querySelector("[data-close]").addEventListener("click", closeModal);
    body.addEventListener("change", () => {
      $("mg-sh-pick").hidden = (body.querySelector('input[name="mg-sh-mode"]:checked') || {}).value !== "selected";
      $("mg-sh-pass-wrap").hidden = (body.querySelector('input[name="mg-sh-vis"]:checked') || {}).value !== "private";
    });
    body.querySelector("[data-go]").addEventListener("click", async e => {
      const mode = body.querySelector('input[name="mg-sh-mode"]:checked').value;
      const visibility = body.querySelector('input[name="mg-sh-vis"]:checked').value;
      const messageIds = [...body.querySelectorAll("#mg-sh-pick input:checked")].map(i => Number(i.value));
      e.target.disabled = true;
      try {
        const r = await api("/shares", jsonBody("POST", {
          conversationId: state.convId, mode, messageIds, visibility,
          password: $("mg-sh-pass").value, title: $("mg-sh-title").value,
        }));
        showShareDone(r.token, visibility === "private");
      } catch (err) { $("mg-sh-err").textContent = err.message; e.target.disabled = false; }
    });
  }
  $("mg-share").addEventListener("click", () => openShare(null));

  function showShareDone(token, locked) {
    const url = shareUrl(token);
    const body = openModal(`<h2 id="mg-modal-title">✓ Link listo</h2>
      <p class="mg-muted">${locked ? "Pásale el link <b>y la contraseña</b> a quien quieras." : "Cualquiera con este link puede leerlo."} Quien no tenga cuenta solo puede leer; para continuar la conversación necesita su cuenta de Manguito Pro.</p>
      <div class="mg-linkbox"><code>${esc(url)}</code><button class="mg-mini" type="button" data-copy-link>Copiar</button></div>
      <div class="mg-modal-actions"><button class="mg-btn-ghost" type="button" data-links>Mis links</button><a class="mg-btn-solid" href="${esc(url)}" target="_blank" rel="noopener">Abrir</a></div>`);
    body.querySelector("[data-copy-link]").addEventListener("click", () => copyText(url, "✓ Link copiado"));
    body.querySelector("[data-links]").addEventListener("click", openLinks);
    copyText(url, "✓ Link copiado");
  }

  async function openLinks() {
    const body = openModal(`<h2 id="mg-modal-title">🔗 Mis links compartidos</h2>
      <p class="mg-muted">Si borras un link, deja de funcionar al toque.</p><div class="mg-share-list" id="mg-links">Cargando…</div>`);
    const MODE = { all: "Todo el chat", result: "Solo el resultado", selected: "Mensajes elegidos" };
    const paint = list => {
      $("mg-links").innerHTML = list.length ? list.map(s => `<div class="mg-share-item"><div><b>${s.locked ? "🔒 " : ""}${esc(s.title)}</b>
        <small>${MODE[s.mode] || ""} · ${s.views} ${s.views === 1 ? "vista" : "vistas"} · ${dayLabel(sqlDate(s.createdAt))}</small></div>
        <button class="mg-mini" type="button" data-cp="${esc(s.token)}">Copiar</button>
        <a class="mg-mini" href="/manguito/s/${esc(s.token)}" target="_blank" rel="noopener">Abrir</a>
        <button class="mg-mini danger" type="button" data-rmlink="${esc(s.token)}" aria-label="Borrar">${IC.trash}</button></div>`).join("")
        : `<p class="mg-muted">Todavía no compartiste ningún chat. Usa «Compartir» arriba a la derecha.</p>`;
    };
    let list = [];
    try { list = (await api("/shares")).shares || []; paint(list); } catch (err) { $("mg-links").textContent = err.message; return; }
    body.addEventListener("click", async e => {
      const cp = e.target.closest("[data-cp]");
      if (cp) { copyText(shareUrl(cp.dataset.cp), "✓ Link copiado"); return; }
      const rm = e.target.closest("[data-rmlink]");
      if (!rm || !confirm("¿Borrar este link? Dejará de funcionar.")) return;
      try { await api("/shares/" + encodeURIComponent(rm.dataset.rmlink), { method: "DELETE" }); list = list.filter(s => s.token !== rm.dataset.rmlink); paint(list); }
      catch (err) { toast(err.message); }
    });
  }

  // ── Selector de modelo (la lista y la validación viven en el servidor) ──
  function fastOn() {
    try { return localStorage.getItem("mg_fast") === "1"; } catch { return false; }
  }
  function fastActive() { return !!(state.models && state.models.current === "opus" && fastOn()); }
  function renderModels() {
    const m = state.models;
    if (!m) return;
    const cur = m.options.find(o => o.id === m.current) || m.options[0];
    $("mg-model-name").textContent = cur.name.replace("Claude ", "") + (cur.id === "opus" && fastOn() ? " ⚡" : "");
    $("mg-model-btn").classList.toggle("danger", !!cur.danger);
    $("mg-model-menu").innerHTML = m.options.map(o => `
      <button type="button" class="mg-model-opt${o.id === m.current ? " on" : ""}${o.danger ? " danger" : ""}" role="option" aria-selected="${o.id === m.current}" data-model="${esc(o.id)}">
        <b>${esc(o.name)}</b>
        <span>${esc(o.note)}</span>
      </button>`).join("") + (cur.id === "opus" ? `<label class="mg-fast"><input type="checkbox" id="mg-fast-chk"${fastOn() ? " checked" : ""}><span><b>⚡ Modo rápido (2x costo)</b><small>Responde mucho más rápido y gasta el doble de créditos.</small></span></label>` : "") + (cur.danger ? `<div class="mg-model-warn">${esc(m.warning)}</div>` : "");
  }
  function setMenu(open) {
    $("mg-model-menu").hidden = !open;
    $("mg-model-btn").setAttribute("aria-expanded", open ? "true" : "false");
  }
  async function chooseModel(id, confirmFable) {
    try {
      state.models = await api("/model", jsonBody("PUT", { model: id, confirmFable: !!confirmFable }));
      renderModels();
      if (id === "fable") toast(state.models.warning);
    } catch (err) {
      if (err.data && err.data.needsConfirm) { askFable(err.message); return; }
      toast(err.message);
    }
  }
  function askFable(warning) {
    const body = openModal(`
      <h3 id="mg-modal-title">Claude Fable 5.2</h3>
      <p class="mg-model-warn">${esc(warning)}</p>
      <p>Fable es el modelo más potente y también el más caro: gasta tus créditos mucho más rápido que los demás.</p>
      <div class="mg-fable-actions">
        <button type="button" class="mg-btn-ghost" id="mg-fable-no">Cancelar</button>
        <button type="button" class="mg-btn-red" id="mg-fable-yes">Entiendo, usar Fable</button>
      </div>`);
    body.querySelector("#mg-fable-no").addEventListener("click", closeModal);
    body.querySelector("#mg-fable-yes").addEventListener("click", () => { closeModal(); chooseModel("fable", true); });
  }
  $("mg-model-btn").addEventListener("click", e => { e.stopPropagation(); setMenu($("mg-model-menu").hidden); });
  $("mg-model-menu").addEventListener("change", e => {
    if (!e.target || e.target.id !== "mg-fast-chk") return;
    try { localStorage.setItem("mg_fast", e.target.checked ? "1" : "0"); } catch { /* sin storage */ }
    renderModels();
  });
  $("mg-model-menu").addEventListener("click", e => {
    const b = e.target.closest("[data-model]");
    if (!b) return;
    setMenu(false);
    chooseModel(b.dataset.model, false);
  });
  document.addEventListener("click", e => { if (!e.target.closest("#mg-model-wrap")) setMenu(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") setMenu(false); });

  // ── Arranque ──
  async function enterApp() {
    let access;
    try { access = await api("/access"); } catch { return false; }
    state.authed = true;
    state.allowed = !!access.allowed;
    state.store = access.store || state.store;
    setWebPrice(access.webPrice);
    state.lapsed = access.lapsed || null;
    document.body.classList.toggle("mg-guest", !state.allowed);
    if (!state.allowed) { showPlans(false); return true; }
    if (!access.configured) { gate("Casi listo", "Manguito Pro todavía no está conectado. Vuelve en un rato.", false); return true; }
    renderMeter(access.meter);
    state.models = access.models || null; renderModels();
    if (location.hash === "#planes") { showPlans(true); }
    else if (state.view !== "chat") showView("chat");
    return true;
  }

  /** ?idea=cv: se guarda porque antes puede tocarle iniciar sesión. */
  function wantedIdea(keep) {
    let id = new URLSearchParams(location.search).get("idea") || "";
    try {
      if (id) sessionStorage.setItem("mg_idea", id); else id = sessionStorage.getItem("mg_idea") || "";
      if (!keep) sessionStorage.removeItem("mg_idea");
    } catch { /* sin storage */ }
    if (location.search) history.replaceState(null, "", location.pathname + location.hash);
    return id;
  }

  async function init() {
    wantedIdea(true);
    // Volver adonde estaba antes de iniciar sesión (link compartido o planes).
    try {
      const back = sessionStorage.getItem("mg_return");
      if (back) {
        sessionStorage.removeItem("mg_return");
        if (/^\/manguito\/s\/[A-Za-z0-9_-]{22}$/.test(back)) { location.replace(back); return; }
        if (back === "/manguito/#planes") history.replaceState(null, "", "/manguito/#planes");
      }
    } catch { /* sin storage */ }

    let access;
    try { access = await api("/access"); }
    catch (err) {
      const code = err.data && err.data.code;
      if (code === "key_changed" || code === "key_off") { showCover(err.message, code === "key_changed"); return; }
      // Quien llega directo (sin sesión) ve la portada para entrar con su correo.
      // Desde la tienda (#planes) se ven los planes, como siempre.
      if (err.status === 401 && location.hash !== "#planes" && location.hash !== "#tienda") { showCover(""); return; }
      if (err.status === 401 || err.status === 403) {
        state.authed = false;
        try { state.store = await api("/api/store/ai-public/info"); } catch { state.store = null; }
        if (state.store && state.store.enabled) { showPlans(false); return; }
        gate("Inicia sesión", "Entra con tu correo o celular: te enviamos un código.", true);
      } else gate("Sin conexión", "No pudimos cargar Manguito Pro. Revisa tu internet y recarga la página.", false);
      return;
    }
    state.authed = true;
    state.allowed = !!access.allowed;
    state.store = access.store || null;
    setWebPrice(access.webPrice);
    state.lapsed = access.lapsed || null;
    // Entró para usarlo (no a mirar paquetes desde la tienda) y su correo no tiene saldo: se le dice.
    state.sinSaldo = !state.allowed && !state.lapsed && !/^#(tienda|planes)$/.test(location.hash) ? access.email || "" : "";
    state.keyUser = access.keyUser || null;
    if (location.hash === "#tienda") history.replaceState(null, "", location.pathname + (state.allowed ? "" : "#planes"));
    document.body.classList.toggle("mg-key-mode", !!state.keyUser);
    if (state.keyUser) {
      // Cliente de un mayorista: sin tienda ni paquetes; su proveedor lo recarga.
      document.querySelectorAll(".mg-brand").forEach(a => { a.href = "/manguito/"; a.title = "Manguito Pro"; });
      if (!state.allowed) {
        const k = state.keyUser;
        const convs = k.conversations ? ` Tus ${k.conversations} conversación(es) siguen guardadas.` : "";
        if (k.status !== "active") gate("Acceso en pausa", "Quien te dio tu key la puso en pausa. Escríbele para reactivarla." + convs, false, true);
        else gate("Se acabaron tus créditos", "Pídele a quien te dio tu key que te recargue y sigues donde lo dejaste." + convs, false, true);
        return;
      }
    }
    if (!state.allowed) {
      if (state.store && state.store.enabled) { showPlans(false); return; }
      gate("Prueba privada", "Manguito Pro está en prueba privada por ahora. ¡Muy pronto para todos! 🥭", false);
      return;
    }
    if (!access.configured) { gate("Casi listo", "Manguito Pro todavía no está conectado. Vuelve en un rato.", false); return; }
    try { applyMode(localStorage.getItem("mg_mode") === "code" ? "code" : "chat"); } catch { /* sin storage */ }
    showView("chat");
    renderMeter(access.meter);
    state.models = access.models || null; renderModels();
    await loadConversations();
    let last = null;
    try { last = Number(localStorage.getItem("mg_conv")) || null; } catch { /* sin storage */ }
    const fromHash = /^#c=(\d+)$/.exec(location.hash);
    if (fromHash) { last = Number(fromHash[1]); history.replaceState(null, "", location.pathname); }
    // Viene del correo de primeros pasos con una idea: chat nuevo con el texto puesto.
    const idea = window.MangoIdeas.byId(wantedIdea());
    if (idea) { newConversation(); applyMode("chat"); window.MangoIdeas.fill(idea.prompt, input); return; }
    if (last && state.conversations.some(c => c.id === last)) await openConversation(last);
    if (location.hash === "#planes") showPlans(true);
    updateSend();
    if (!matchMedia("(pointer: coarse)").matches && state.view === "chat") input.focus();
  }

  init().finally(() => document.documentElement.classList.add("mg-listo")); // ver js/manguito-carga.js
})();
