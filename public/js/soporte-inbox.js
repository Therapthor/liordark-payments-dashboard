// Soportes — UNA bandeja, como WhatsApp Web.
// Izquierda: conversaciones (buscador + Todos / Te esperan / Cerrados). Derecha: el chat completo de esa persona, con
// sus reportes y pedidos de desbloqueo dentro de la línea de tiempo y la franja «🧠 Contexto de la IA».
// Servidor: routes/support-ai.routes.ts (/api/support-ai/inbox…) → services/support-inbox.service.ts.
// Las acciones de los reportes (Reemplazar, En revisión, Listo…) y la ventana «Reemplazar cuenta» están en soportes.js.
// Regla del panel: nada se llama antes de boot() (start() lo llama app.js) y las consultas de fondo son «quiet»
// (un 401 no recarga la página: antes de iniciar sesión daría un bucle).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const enc = encodeURIComponent;
  const nl = s => esc(s).replace(/\n/g, "<br>");

  async function call(method, path, body, quiet) {
    const res = await fetch("/api/support-ai" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { if (!quiet && window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }
  const actions = () => (window.LiordarkSoportes && window.LiordarkSoportes.actions) || null;

  // ───────────── Fechas (hora de Lima) ─────────────
  const LIMA = "America/Lima";
  const parse = s => { if (!s) return null; const d = new Date(/Z$/i.test(s) ? s : String(s).replace(" ", "T") + "Z"); return isNaN(d) ? null : d; };
  const dayKey = d => d.toLocaleDateString("en-CA", { timeZone: LIMA });
  const hhmm = d => (d ? d.toLocaleTimeString("es-PE", { timeZone: LIMA, hour: "2-digit", minute: "2-digit", hour12: false }) : "");
  const ddmm = (d, withYear) => d.toLocaleDateString("es-PE", { timeZone: LIMA, day: "2-digit", month: "2-digit", ...(withYear ? { year: "numeric" } : {}) });
  const todayKey = () => dayKey(new Date());
  const yesterdayKey = () => dayKey(new Date(Date.now() - 864e5));
  function dayLabel(d) {
    const k = dayKey(d);
    if (k === todayKey()) return "Hoy";
    if (k === yesterdayKey()) return "Ayer";
    return ddmm(d, k.slice(0, 4) !== todayKey().slice(0, 4));
  }
  function rowTime(iso) {
    const d = parse(iso); if (!d) return "";
    const k = dayKey(d);
    return k === todayKey() ? hhmm(d) : k === yesterdayKey() ? "Ayer" : ddmm(d);
  }
  const ago = iso => {
    const d = parse(iso); if (!d) return "";
    const m = Math.round((Date.now() - d.getTime()) / 60000);
    return m < 1 ? "recién" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
  };

  // ───────────── Estado ─────────────
  let filter = "all", query = "";
  let rows = [], counts = null;
  let openKey = null, detail = null;
  let listSeq = 0, listSig = "", headSig = "", tlSig = "";
  let detailBusy = false, sending = false, started = false, idleTick = 0;
  let quick = {};
  const tkAcc = new Set();        // reportes con «Ver cuenta» abierto
  const tkReply = new Map();      // reportes con el formulario de respuesta abierto → borrador
  // Correos mal escritos: lista desplegada en la incidencia del sistema; los reiniciados se quedan marcados mientras la pantalla siga abierta.
  let badOpen = false, polishRestore = false;
  const badDone = new Map();      // clienteId → fila reiniciada
  const badSeen = new Map();      // clienteId → última fila vista (para seguir mostrándola como «Reiniciado»)
  const badBusy = new Set();
  const STATE = { waiting: ["Te espera", "st-waiting"], ai: ["Con la IA", "st-ai"], human: ["En curso", "st-human"], closed: ["Cerrado", "st-closed"] };
  const isMobile = () => !!(window.matchMedia && window.matchMedia("(max-width: 760px)").matches);
  const viewVisible = () => { const v = $("view-soportes"); return !!v && !v.hidden; };

  const avatarHtml = (av, cls) => `<span class="sx-av${cls ? " " + cls : ""}" style="--h:${Number(av.hue) || 0}">${av.emoji || esc(av.text)}</span>`;

  // ───────────── Lista ─────────────
  function setBadge() {
    if (!counts) return;
    const b = $("soportes-badge"); if (b) { b.textContent = String(counts.badge); b.hidden = !counts.badge; }
    const w = $("sx-waiting-count"); if (w) { w.textContent = String(counts.waiting); w.hidden = !counts.waiting; }
  }

  function rowHtml(r) {
    const [label, cls] = STATE[r.state] || STATE.human;
    return `<button type="button" class="sx-row${r.key === openKey ? " on" : ""}${r.unread ? " unread" : ""}${r.state === "closed" ? " closed" : ""}" data-key="${esc(r.key)}" role="listitem">
      ${avatarHtml(r.avatar)}
      <span class="sx-row-body">
        <span class="sx-row-top"><b class="sx-row-title">${esc(r.title)}</b><span class="sx-dot ${cls}" title="${label}" aria-label="${label}"></span><time>${esc(rowTime(r.lastAt))}</time></span>
        <span class="sx-row-bot"><span class="sx-row-prev">${esc(r.preview || "Sin mensajes")}</span>${r.unread ? `<span class="sx-bubble" aria-label="${r.unread} sin leer">${r.unread > 99 ? "99+" : r.unread}</span>` : ""}</span>
      </span>
    </button>`;
  }

  function renderList() {
    const html = rows.length ? rows.map(rowHtml).join("")
      : `<p class="sx-none">${query ? "No hay conversaciones con ese celular o nombre." : filter === "waiting" ? "Nadie te espera 🎉" : filter === "closed" ? "No hay conversaciones cerradas." : "Todavía no hay conversaciones."}</p>`;
    if (html === listSig) return;
    listSig = html;
    $("sx-list").innerHTML = html;
  }

  async function loadList() {
    const seq = ++listSeq;
    try {
      const d = await call("GET", `/inbox?filter=${filter}&q=${enc(query)}`, undefined, true);
      if (seq !== listSeq) return;
      rows = d.rows; counts = d.counts;
      setBadge(); renderList();
    } catch { /* sin red: se reintenta en 5 s */ }
  }

  // ───────────── Chat: cabecera y contexto ─────────────
  function renderHead(d) {
    const av = $("sx-head-av");
    av.style.setProperty("--h", String(Number(d.avatar.hue) || 0));
    av.textContent = d.avatar.emoji || d.avatar.text;
    const [label, cls] = STATE[d.state] || STATE.human;
    const plain = s => String(s).replace(/\D/g, "");
    const showPhone = d.phone && plain(d.title) !== d.phone;
    const sub = d.kind === "system" ? "Avisos automáticos del sistema"
      : d.kind === "phone" ? "Sin cuenta en la tienda"
      : d.kind === "anon" ? "Sin sesión en la tienda"
      : d.kind === "wholesaler" ? "" : "Cliente de la tienda";
    $("chat-info").innerHTML = `<span class="sx-head-name">${esc(d.title)}${d.wholesaler ? ` <span class="sx-tag">Mayorista</span>` : ""}</span>
      <small>${showPhone ? esc(d.phone) + (sub ? " · " : "") : ""}${esc(sub)}${d.kind !== "system" ? ` · <span class="sx-st ${cls}">${label}</span>` : ""}</small>`;
    $("sx-accounts-btn").hidden = !d.canAccounts;
    renderBadBar(d);
  }

  // ───────────── Correos mal escritos ─────────────
  const BAD_INCIDENT = /direcciones mal escritas/i;
  const markMail = r => {
    const [a, b] = r.bad || [0, 0], e = r.email || "";
    return `${esc(e.slice(0, a))}<mark class="sx-bad-mark">${esc(e.slice(a, b))}</mark>${esc(e.slice(b))}`;
  };
  const fmtFull = p => { const d = String(p || "").replace(/\D/g, ""); return d.length === 11 && d.startsWith("51") ? `+51 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : String(p || ""); };
  const fmtWhen = iso => { const d = parse(iso); return d ? `${ddmm(d)} ${hhmm(d)}` : ""; };
  function badRowById(id) {
    id = Number(id);
    const list = [...((detail && detail.badEmails) || []), ...(detail && detail.badEmail ? [detail.badEmail] : [])];
    return list.find(r => r.customerId === id) || badSeen.get(id) || null;
  }
  // Quien entra solo con correo no se puede «reiniciar» (se quedaría sin forma de entrar): se corrige.
  const badBtns = r => `<button type="button" class="btn-secondary btn-sm" data-bad-act="fix" data-id="${r.customerId}"${badBusy.has(r.customerId) ? " disabled" : ""}>✏️ Corregir y reenviar</button>` +
    (r.solo ? "" : ` <button type="button" class="btn-secondary btn-sm" data-bad-act="reset" data-id="${r.customerId}"${badBusy.has(r.customerId) ? " disabled" : ""}>🔄 Reiniciar correo</button>`);
  function badRowHtml(r, done) {
    const kinds = r.kinds && r.kinds.length ? r.kinds.map(k => esc(k.label) + (k.count > 1 ? ` ×${k.count}` : "")).join(" · ") : "";
    const fail = r.source === "registro"
      ? `Falló: ${kinds || "correo"}${r.lastAt ? ` · ${esc(fmtWhen(r.lastAt))}` : ""}`
      : "Se ve mal escrito (aún sin envío fallido registrado)";
    return `<li class="sx-bad-row${done ? " done" : ""}" data-bad="${r.customerId}">
      <div class="sx-bad-info">
        <b class="sx-bad-phone">${r.solo ? "Solo correo" : esc(fmtFull(r.phone))}</b>
        <code class="sx-bad-mail">${markMail(r)}</code>
        ${r.suggestion ? `<span class="sx-bad-sug">¿<b>${esc(r.suggestion)}</b>?</span>` : ""}
        <small>${fail}</small>
      </div>
      <div class="sx-bad-btns">${done
        ? `<span class="sp-pill is-done">✓ Listo</span>`
        : `<button type="button" class="sp-btn-ink sp-btn-sm" data-bad-act="notify" data-id="${r.customerId}">💬 Avisar</button>
           ${badBtns(r)}`}</div>
    </li>`;
  }
  function badBlockHtml(d) {
    const live = (d && d.badEmails) || [];
    live.forEach(r => badSeen.set(r.customerId, r));
    const liveIds = new Set(live.map(r => r.customerId));
    const doneRows = [...badDone.keys()].filter(id => !liveIds.has(id)).map(id => badSeen.get(id)).filter(Boolean);
    const items = live.map(r => badRowHtml(r, badDone.has(r.customerId))).concat(doneRows.map(r => badRowHtml(r, true))).join("");
    return `<button type="button" class="sx-bad-toggle" data-bad-act="toggle" aria-expanded="${badOpen}">📋 Ver correos mal escritos (${live.length}) <span class="sx-bad-caret">${badOpen ? "▴" : "▾"}</span></button>
      ${badOpen ? (items ? `<ul class="sx-bad-list">${items}</ul>` : `<p class="sx-bad-empty">No hay correos mal escritos por ahora 🎉</p>`) : ""}`;
  }
  function renderBadBar(d) {
    const bar = $("sx-badbar"), r = d && d.badEmail;
    bar.hidden = !r;
    if (!r) { bar.innerHTML = ""; return; }
    bar.innerHTML = `<span class="sx-bad-tag">⚠️ Correo mal escrito</span>
      <code class="sx-bad-mail">${markMail(r)}</code>
      <span class="sx-bad-btns"><button type="button" class="sp-btn-ink sp-btn-sm" data-bad-act="notify" data-id="${r.customerId}">💬 Avisar</button>
      ${badBtns(r)}</span>`;
  }
  function restorePolish() {
    if (!polishRestore) return;
    polishRestore = false;
    try { $("chat-polish").checked = localStorage.getItem("sia_polish") !== "0"; } catch { $("chat-polish").checked = true; }
  }
  async function badNotify(r) {
    if (!r) return;
    if (openKey !== r.key) await openConv(r.key);
    if (!detail || !detail.canSend) { note("⚠️ " + ((detail && detail.hint) || "No se le puede escribir a esta persona.")); return; }
    const ask = r.suggestion ? ` ¿Es «${r.suggestion}»?` : "";
    const msg = `Hola 👋 Tu correo «${r.email}» parece mal escrito y no te llegan nuestros avisos.${ask} Entra a liordark.com y te pediremos escribirlo de nuevo, o respóndeme por aquí con tu correo correcto.`;
    const ta = $("chat-text");
    ta.value = ta.value.trim() ? ta.value.trim() + "\n" + msg : msg;
    autosize();
    // La corrección con IA podría «arreglar» el correo dentro del texto: queda apagada solo para este mensaje.
    if ($("chat-polish").checked) { $("chat-polish").checked = false; polishRestore = true; }
    note("✏️ Revisa el mensaje y envíalo con Enter. (Corrección con IA apagada para este mensaje.)");
    ta.focus();
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch { /* sin selección */ }
  }
  async function badReset(r, btn) {
    if (!r || badBusy.has(r.customerId)) return;
    if (!confirm(`¿Reiniciar el correo del cliente ${fmtFull(r.phone)}?\n\nSe borra «${r.email}» y la próxima vez que entre a liordark.com se le pedirá escribirlo de nuevo. Le dejamos un aviso en su campanita.`)) return;
    badBusy.add(r.customerId); if (btn) btn.disabled = true;
    try {
      await call("POST", `/inbox/bad-emails/${r.customerId}/reset`, {});
      badSeen.set(r.customerId, r); badDone.set(r.customerId, r);
      if (actions() && actions().toast) actions().toast("🔄 Correo reiniciado. Le dejamos un aviso en su campanita.");
      tlSig = ""; headSig = "";
      await pollDetail(true);
      if (detail) renderTimeline(detail, false);
      loadList();
    } catch (err) { note("⚠️ " + err.message); if (btn) btn.disabled = false; }
    badBusy.delete(r.customerId);
  }
  async function badFix(r) {
    if (!r || badBusy.has(r.customerId)) return;
    const v = prompt(`Correo correcto (confírmalo con el cliente).\nSe guarda y se le reenvían su bienvenida y los datos de sus cuentas:`, r.suggestion || r.email);
    if (v === null || !v.trim()) return;
    badBusy.add(r.customerId);
    try {
      if (await window.LiordarkFixEmail(r.customerId, v.trim())) {
        badSeen.set(r.customerId, r); badDone.set(r.customerId, r);
        tlSig = ""; headSig = "";
        await pollDetail(true);
        if (detail) renderTimeline(detail, false);
        loadList();
      }
    } catch (err) { alert(err.message); }
    badBusy.delete(r.customerId);
  }
  function badAction(act, id, btn) {
    if (act === "toggle") { badOpen = !badOpen; tlSig = ""; if (detail) renderTimeline(detail, false); return; }
    const r = badRowById(id);
    if (act === "notify") badNotify(r);
    else if (act === "reset") badReset(r, btn);
    else if (act === "fix") badFix(r);
  }

  const CTX_SRC = { pase: "Resumen de la IA al pasar con una persona", resumen: "Resumen pedido por ti", reporte: "Del último reporte", tema: "Tema del chat" };
  function renderCtx(d) {
    const box = $("sx-ctx");
    box.hidden = d.kind === "system";
    $("sx-summarize").hidden = !d.aiOn;
    const c = d.context || { text: "" };
    $("sx-ctx-body").innerHTML = c.text
      ? `<p>${nl(c.text)}</p><small>${esc(CTX_SRC[c.source] || "")}${c.at ? " · " + esc(ago(c.at)) : ""}</small>`
      : `<p class="sx-ctx-none">Todavía no hay contexto${d.aiOn ? ". Toca «🧠 Resumir» y la IA te lo prepara" : ""}.</p>`;
  }
  function setCtxFold(folded) {
    $("sx-ctx").classList.toggle("folded", folded);
    $("sx-ctx-toggle").setAttribute("aria-expanded", folded ? "false" : "true");
    try { localStorage.setItem("sx_ctx_fold", folded ? "1" : "0"); } catch { /* sin almacenamiento */ }
  }

  // ───────────── Chat: línea de tiempo ─────────────
  function statusPill(t) {
    if (t.status === "pending") return `<span class="sp-pill is-new">Nuevo</span>`;
    if (t.status === "seen") return `<span class="sp-pill is-review">En revisión</span>`;
    const label = t.resolution === "replaced" ? "Cuenta reemplazada" : t.resolution === "reactivated" ? "Reactivada" : t.resolution === "solved" ? "Resuelto" : t.resolution === "active" ? "Tenía suscripción" : "Resuelto";
    return `<span class="sp-pill is-done">${label}</span>`;
  }

  function msgHtml(m) {
    const t = hhmm(parse(m.at));
    if (m.role === "action") return `<div class="sx-sys">🛠 ${esc(m.text)}</div>`;
    if (m.role === "system") return `<div class="sx-sys">${esc(m.text)}</div>`;
    const imgs = (m.images || []).map(i => i.url
      ? `<img class="sca-img" src="${esc(i.url)}" data-full="${esc(i.url)}" alt="${m.role === "customer" ? "Captura de la persona" : "Imagen enviada"}" loading="lazy" tabindex="0" role="button" title="Ver en grande">`
      : `<em>(imagen eliminada tras 30 días)</em>`).join("");
    const pol = m.polished ? `<details class="sca-orig"><summary>✨ corregido · ver original</summary><p>${nl(m.original)}</p></details>` : "";
    const cls = m.role === "admin" ? "out" : m.role === "assistant" ? "in ai" : "in";
    const who = m.role === "assistant" ? `<span class="sx-who" title="${esc(m.model || "")}">🥭 IA</span>` : "";
    return `<div class="sx-m ${cls}">${who}${imgs}${m.text ? `<p>${nl(m.text)}</p>` : ""}${pol}<time>${esc(t)}</time></div>`;
  }

  function replyFormHtml(t) {
    if (!tkReply.has(t.id)) return "";
    return `<form class="sx-tk-form" data-tk-form="${t.id}">
      <textarea maxlength="600" rows="2" placeholder="${t.wholesalerId ? "Mensaje para el mayorista…" : "Mensaje para el cliente…"}">${esc(tkReply.get(t.id))}</textarea>
      <div class="sx-tk-form-foot"><small>Le llega a su campanita${t.wholesalerId ? "" : " y a su correo (si tiene)"}.</small>
        <span><button type="button" class="btn-secondary btn-sm" data-tk-act="reply-cancel" data-id="${t.id}">Cancelar</button> <button type="submit" class="sp-btn-ink sp-btn-sm">Enviar</button></span></div>
    </form>`;
  }

  function ticketHtml(t, at) {
    const when = hhmm(parse(at));
    if (t.kind === "system") {
      const open = t.status !== "attended";
      return `<div class="sx-card sx-sysinc${open ? "" : " done"}" data-tk="${t.id}">
        <div class="sx-card-top"><b>⚠️ ${esc(t.platformTag)}</b>${open ? `<span class="sp-pill is-new">Abierta</span>` : `<span class="sp-pill is-done">Resuelto</span>`}</div>
        <p class="sx-card-text">${esc(t.problem)}</p>
        ${BAD_INCIDENT.test(t.problem) && detail && detail.key === "sys" ? badBlockHtml(detail) : ""}
        ${t.details ? `<button type="button" class="sx-link" data-tk-act="acc" data-id="${t.id}" aria-expanded="${tkAcc.has(t.id)}">Ver detalle ${tkAcc.has(t.id) ? "▴" : "▾"}</button>${tkAcc.has(t.id) ? `<pre class="soporte-details">${esc(t.details)}</pre>` : ""}` : ""}
        ${open ? `<div class="sx-card-actions"><button class="sp-btn-ink sp-btn-sm" type="button" data-tk-act="sys-solve" data-id="${t.id}">Marcar resuelto</button></div>` : ""}
        <time>${esc(when)}</time>
      </div>`;
    }
    if (t.kind === "renewal") {
      const openR = t.status !== "attended";
      const accR = `<button type="button" class="sx-link" data-tk-act="acc" data-id="${t.id}" aria-expanded="${tkAcc.has(t.id)}">Ver cuenta ${tkAcc.has(t.id) ? "▴" : "▾"}</button>` +
        (tkAcc.has(t.id) ? `<div class="sp-account">
          <div><span>Correo</span><code>${esc(t.accountEmail)}</code></div>
          <div><span>Contraseña</span><code>${esc(t.accountPassword)}</code></div>
          ${t.profileName ? `<div><span>Perfil</span><code>${esc(t.profileName)}</code></div>` : ""}
          ${t.provider ? `<div><span>Proveedor</span><code>${esc(t.provider)}</code></div>` : ""}</div>` : "");
      return `<div class="sx-card sx-ticket${openR ? " is-new" : " done"}" data-tk="${t.id}">
        <div class="sx-card-top"><b>🔄 Renovar con tu proveedor · ${esc(t.platformTag)}</b>${openR ? `<span class="sp-pill is-new">Pendiente</span>` : `<span class="sp-pill is-done">Renovada</span>`}</div>
        <p class="sx-card-text">${openR
          ? "El cliente ya pagó su renovación. Renuévala con tu proveedor y toca «Ya la renové»: recién ahí se le suman los días y le avisamos."
          : "Renovada: se le sumaron los días y se le avisó."}</p>
        ${accR}
        ${openR ? `<div class="sx-card-actions">
          <button class="sp-btn-ink sp-btn-sm" type="button" data-tk-act="provider-renewed" data-id="${t.id}">✅ Ya la renové</button>
          <button class="btn-secondary btn-sm" type="button" data-tk-act="reply" data-id="${t.id}">💬 Responder</button>
        </div>` : ""}${replyFormHtml(t)}
        <time>${esc(when)}</time>
      </div>`;
    }
    const open = t.status !== "attended";
    const codes = t.kind === "codes";
    const who = t.wholesalerId ? `<span class="sx-card-sub">🏪 Cliente de ${esc(t.wholesalerName || "mayorista")}: <b>${esc(t.clientPhone)}</b></span>` : "";
    const acc = t.accountEmail || t.accountPassword
      ? `<button type="button" class="sx-link" data-tk-act="acc" data-id="${t.id}" aria-expanded="${tkAcc.has(t.id)}">Ver cuenta ${tkAcc.has(t.id) ? "▴" : "▾"}</button>` +
        (tkAcc.has(t.id) ? `<div class="sp-account">
          <div><span>Correo</span><code>${esc(t.accountEmail)}</code></div>
          <div><span>Contraseña</span><code>${esc(t.accountPassword)}</code></div>
          ${t.profileName ? `<div><span>Perfil</span><code>${esc(t.profileName)}</code></div>` : ""}
          ${t.provider ? `<div><span>Proveedor</span><code>${esc(t.provider)}</code></div>` : ""}</div>` : "")
      : "";
    const btns = !open ? "" : `<div class="sx-card-actions">
        ${codes ? `<button class="sp-btn-ink sp-btn-sm" type="button" data-tk-act="reset-codes" data-id="${t.id}">🔑 Restablecer códigos</button>`
          : `<button class="sp-btn-ink sp-btn-sm" type="button" data-tk-act="replace" data-id="${t.id}">🔁 Reemplazar cuenta</button>`}
        ${t.status === "pending" ? `<button class="btn-secondary btn-sm" type="button" data-tk-act="review" data-id="${t.id}">🔎 En revisión</button>` : ""}
        <button class="btn-secondary btn-sm" type="button" data-tk-act="solved" data-id="${t.id}">🎉 Listo</button>
        <button class="btn-secondary btn-sm" type="button" data-tk-act="reply" data-id="${t.id}">💬 Responder</button>
        <button class="sp-more sx-more-sm" type="button" data-tk-act="more" data-id="${t.id}" aria-label="Más acciones" title="Más acciones">⋯</button>
      </div>`;
    const undo = !open && t.undoId ? `<div class="sx-card-actions"><button class="btn-secondary btn-sm" type="button" data-tk-act="undo" data-id="${t.id}">↩️ Reversa</button></div>` : "";
    return `<div class="sx-card sx-ticket${open ? "" : " done"}${t.status === "pending" ? " is-new" : ""}" data-tk="${t.id}">
      <div class="sx-card-top"><b>${codes ? "🔑" : "📋"} Reporte · ${esc(t.platformTag)}</b>${statusPill(t)}</div>
      <p class="sx-card-text">${esc(t.problem || "Sin suscripción")}</p>
      ${who}${acc}${btns}${undo}${replyFormHtml(t)}
      <time>${esc(when)}</time>
    </div>`;
  }

  function unlockHtml(u, at) {
    const pending = u.status === "pending";
    const pill = pending ? `<span class="sp-pill is-new">Pendiente</span>` : u.status === "approved" ? `<span class="sp-pill is-done">Desbloqueado</span>` : `<span class="sp-pill is-review">Rechazado</span>`;
    return `<div class="sx-card sx-unlock${pending ? " is-new" : " done"}">
      <div class="sx-card-top"><b>🔓 Pide desbloquear su ingreso</b>${pill}</div>
      ${u.note ? `<p class="sx-card-text">${esc(u.note)}</p>` : ""}
      ${pending ? `<div class="sx-card-actions"><button class="sp-btn-ink sp-btn-sm" type="button" data-unlock-act="approve" data-id="${u.id}">Aprobar</button><button class="btn-secondary btn-sm" type="button" data-unlock-act="reject" data-id="${u.id}">Rechazar</button></div>` : ""}
      <time>${esc(hhmm(parse(at)))}</time>
    </div>`;
  }

  function timelineHtml(items) {
    let lastDay = "", out = "";
    for (const it of items) {
      const d = parse(it.at);
      if (d) { const k = dayKey(d); if (k !== lastDay) { lastDay = k; out += `<div class="sx-day"><span>${esc(dayLabel(d))}</span></div>`; } }
      if (it.t === "msg") out += msgHtml(it);
      else if (it.t === "ticket") out += ticketHtml(it.ticket, it.at);
      else if (it.t === "unlock") out += unlockHtml(it.unlock, it.at);
      else if (it.t === "reply") out += `<div class="sx-m out"><span class="sx-ref">↪ Respuesta al reporte · ${esc(it.ticketLabel)}</span><p>${nl(it.text)}</p><time>${esc(hhmm(parse(it.at)))}</time></div>`;
    }
    return out || `<p class="sx-none">Todavía no hay mensajes.</p>`;
  }

  function renderTimeline(d, scrollBottom) {
    const box = $("chat-msgs");
    const sig = JSON.stringify(d.timeline) + "|" + [...tkAcc].join(",") + "|" + [...tkReply.keys()].join(",")
      + "|" + (d.badEmails ? badOpen + JSON.stringify(d.badEmails) + [...badDone.keys()].join(",") + [...badBusy].join(",") : "");
    if (sig === tlSig && !scrollBottom) return;
    // No pisar lo que se está escribiendo en el formulario de un reporte.
    if (!scrollBottom && box.querySelector("textarea:focus")) return;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
    tlSig = sig;
    box.innerHTML = timelineHtml(d.timeline);
    if (scrollBottom || atBottom) box.scrollTop = box.scrollHeight;
  }

  // ───────────── Chat: composer y herramientas según la persona ─────────────
  const NO_ACCOUNT = "Esta persona no tiene cuenta en la tienda: ese comando no aplica.";
  const NO_WHOLESALER = "Esta conversación es de un mayorista: ese comando no aplica (puedes responder y enviar imágenes).";
  function applyComposer(d) {
    const off = !d.canSend;
    $("sx-composer-off").hidden = !off;
    $("sx-composer-off").textContent = off ? d.hint : "";
    $("sx-composer-row").hidden = off;
    $("sx-polish-wrap").hidden = off;
    $("chat-quick").hidden = off || $("sx-quick-toggle").getAttribute("aria-expanded") !== "true";
    $("sx-quick-toggle").hidden = off;
    $("chat-attach").hidden = d.mode !== "chat";
    $("chat-text").maxLength = d.maxLen || 1500;
    $("chat-note").textContent = $("chat-note").dataset.keep === "1" ? $("chat-note").textContent : (d.canSend && d.hint ? d.hint : "");
    const can = d.canSend && d.mode === "chat";
    const btn = q => document.querySelector(`#chat-quick [data-q="${q}"]`);
    for (const q of ["code", "account", "renew"]) { const b = btn(q); if (b) { b.disabled = !(can && d.canTools); b.title = d.wholesaler ? NO_WHOLESALER : !d.canTools ? NO_ACCOUNT : ""; } }
    const buy = btn("buy"); if (buy) { buy.disabled = !can || d.wholesaler; buy.title = d.wholesaler ? NO_WHOLESALER : ""; }
    const bye = btn("bye"); if (bye) bye.disabled = !can;
    const welcome = btn("welcome"); if (welcome) welcome.disabled = !d.canSend;
    if (!d.canAccounts && accountsOpen) { accountsOpen = false; $("chat-accounts").hidden = true; }
    if (!can) { pickKind = ""; $("chat-pick").hidden = true; }
  }

  function applyDetail(d, scrollBottom) {
    detail = d;
    const hs = JSON.stringify({ ...d, timeline: 0 });
    if (hs !== headSig) { headSig = hs; renderHead(d); renderCtx(d); applyComposer(d); }
    renderTimeline(d, scrollBottom);
  }

  async function openConv(key) {
    if (openKey !== key) {
      openKey = key; detail = null; headSig = ""; tlSig = "";
      tkAcc.clear(); tkReply.clear(); badDone.clear(); badSeen.clear(); badBusy.clear(); badOpen = false; restorePolish();
      accountsOpen = false; $("chat-accounts").hidden = true; $("chat-quick-edit").hidden = true; pickKind = ""; $("chat-pick").hidden = true;
      clearPending(); $("chat-text").value = ""; autosize(); hideSlash(); $("chat-note").textContent = ""; delete $("chat-note").dataset.keep;
    }
    $("sx").classList.add("sx-open");
    $("sx-blank").hidden = true;
    $("chat-detail").hidden = false;
    $("chat-msgs").innerHTML = `<p class="sx-none">Cargando…</p>`;
    renderList();
    try {
      const d = await call("GET", `/inbox/${enc(key)}`);
      if (key !== openKey) return;
      applyDetail(d, true);
      loadList();
    } catch (err) { if (key === openKey) $("chat-msgs").innerHTML = `<p class="sx-none">${esc(err.message)}</p>`; }
    if (!isMobile()) $("chat-text").focus();
  }

  function closeConv() {
    openKey = null; detail = null;
    $("sx").classList.remove("sx-open");
    $("chat-detail").hidden = true; $("sx-blank").hidden = false;
    renderList();
    loadList();
  }

  async function pollDetail(force) {
    const key = openKey;
    if (!key || (detailBusy && !force)) return;
    detailBusy = true;
    try {
      const d = await call("GET", `/inbox/${enc(key)}`, undefined, true);
      if (key === openKey && !sending) applyDetail(d, false);
    } catch { /* reintenta */ } finally { detailBusy = false; }
  }

  function refresh() { loadList(); if (openKey) pollDetail(true); }

  // ───────────── Enviar ─────────────
  const note = t => { const n = $("chat-note"); n.textContent = t || ""; n.dataset.keep = t ? "1" : ""; };
  function autosize() { const t = $("chat-text"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 140) + "px"; }

  async function sendReply(e) {
    if (e) e.preventDefault();
    const t = $("chat-text"), text = t.value.trim();
    if ((!text && !pending.length) || !openKey || !detail || !detail.canSend || sending) return;
    sending = true; $("chat-send").disabled = true;
    const key = openKey, polish = $("chat-polish").checked;
    try {
      const ids = [];
      for (let i = 0; i < pending.length; i++) {
        note(`Subiendo imagen ${i + 1} de ${pending.length}…`);
        ids.push((await uploadImage(key, pending[i].blob)).id);
      }
      note(polish && text ? "✨ Corrigiendo con IA…" : "Enviando…");
      const d = await call("POST", `/inbox/${enc(key)}/send`, { text, images: ids, polish });
      if (key !== openKey) return;
      t.value = ""; autosize(); clearPending(); hideSlash();
      restorePolish();
      note(d.polished ? "✨ Corregido con IA (toca «ver original» en tu mensaje)." : "");
      applyDetail(d, true);
      loadList();
    } catch (err) { note("⚠️ " + err.message); }
    sending = false; $("chat-send").disabled = false;
    t.focus();
  }

  async function uploadImage(key, blob) {
    const fd = new FormData();
    fd.append("image", blob, "imagen");
    const res = await fetch(`/api/support-ai/inbox/${enc(key)}/upload`, { method: "POST", credentials: "include", body: fd });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo subir la imagen.");
    return data;
  }

  async function closeCurrent() {
    if (!openKey || !confirm("¿Cerrar el chat con esta persona? Ya no podrá escribir en él (los reportes se cierran con sus propios botones).")) return;
    try { applyDetail(await call("POST", `/inbox/${enc(openKey)}/close`, {}), false); loadList(); } catch (err) { note("⚠️ " + err.message); }
  }

  // ───────────── Respuestas rápidas, cuentas, cuadros ─────────────
  let accountsOpen = false, pickKind = "";
  function fmtDay(iso) { if (!iso) return "—"; const [y, m, d] = String(iso).slice(0, 10).split("-"); return d && m && y ? `${d}/${m}/${y}` : iso; }

  async function loadQuick() {
    try { const r = await call("GET", "/quick-replies", undefined, true); quick = {}; (r.replies || []).forEach(x => { quick[x.id] = x.text; }); } catch { /* sin red */ }
  }

  async function toggleAccounts(force) {
    const box = $("chat-accounts");
    if (!openKey || !detail || !detail.canAccounts) { note(NO_ACCOUNT); return; }
    accountsOpen = force === undefined ? !accountsOpen : force;
    box.hidden = !accountsOpen;
    if (!accountsOpen) return;
    box.innerHTML = `<p class="feed-empty">Cargando cuentas…</p>`;
    const key = openKey;
    try {
      const d = await call("GET", `/inbox/${enc(key)}/accounts`);
      if (key !== openKey) return;
      const act = d.active.map(a => `<div class="sp-acc-row" data-codes="${a.codesAccountId || ""}">
          <div class="sp-acc-main"><b>${esc(a.platformTag || a.platform)}</b><span>${esc(a.email)}</span><small>${d.wholesaler && a.clientPhone ? "Cliente " + esc(a.clientPhone) + " · " : ""}${a.profileName ? esc(a.profileName) + " · " : ""}Vence ${esc(fmtDay(a.expiresAt))}</small></div>
          <div class="sp-acc-btns">
            ${d.wholesaler ? "" : a.codesAccountId ? `<button type="button" class="sp-btn-ink sp-btn-sm" data-sendcode="${a.codesAccountId}">🔑 Enviar código al chat</button>` : `<span class="sp-pill is-review">Sin códigos</span>`}
            ${a.ref ? `<button type="button" class="btn-secondary btn-sm" data-replace-ref="${esc(a.ref)}" data-platform="${esc(a.platformTag || a.platform)}" data-email="${esc(a.email)}" data-phone="${esc(a.clientPhone || "")}" title="Cambiarle esta cuenta por otra">🔄 Reemplazar</button>` : ""}
          </div>
        </div>`).join("");
      const exp = d.expired.map(a => `<div class="sp-acc-row is-old"><div class="sp-acc-main"><b>${esc(a.platform)}</b><span>${esc(a.email)}</span><small>${a.profileName ? esc(a.profileName) + " · " : ""}Venció ${esc(fmtDay(a.expiresAt))}</small></div></div>`).join("");
      box.innerHTML = `<div class="sp-acc-head"><b>${d.wholesaler ? "Cuentas de los clientes del mayorista" : "Cuentas del cliente"}</b><button type="button" class="sp-link" data-acc-close>Cerrar ✕</button></div>
        ${act || `<p class="sp-acc-none">No tiene cuentas vigentes.</p>`}
        ${exp ? `<details class="sp-acc-old"><summary>Vencidas (${d.expired.length})</summary>${exp}</details>` : ""}
        <p class="sp-acc-msg" id="chat-acc-msg"></p>`;
    } catch (err) { box.innerHTML = `<p class="feed-empty">${esc(err.message)}</p>`; }
  }

  // 🔄 Reemplazar: abre la MISMA ventana de Accesos y de los reportes (soportes.js) con esa cuenta ya elegida.
  function replaceFromChat(btn) {
    if (!openKey) return;
    const key = openKey, ref = btn.dataset.replaceRef;
    if (!window.LiordarkReplace) { note("No se pudo abrir el reemplazo. Recarga la página."); return; }
    const who = btn.dataset.phone ? ` · cliente ${btn.dataset.phone}` : "";
    window.LiordarkReplace.open({
      info: `${btn.dataset.platform} · ${btn.dataset.email}${who}`,
      phone: btn.dataset.phone || "",
      optionsUrl: `/api/support-ai/inbox/${enc(key)}/replace-options?ref=${enc(ref)}`,
      replaceUrl: `/api/support-ai/inbox/${enc(key)}/replace?ref=${enc(ref)}`,
      after: async () => {
        if (key !== openKey) { loadList(); return; }
        try { const d = await call("GET", `/inbox/${enc(key)}`, undefined, true); if (key === openKey) applyDetail(d, true); } catch { /* el sondeo lo repone */ }
        loadList();
        if (accountsOpen) toggleAccounts(false); // se cierra para ver la nota nueva en la línea de tiempo
      },
    });
  }

  async function sendCode(accountId, btn) {
    if (!openKey) return;
    const msgEl = $("chat-acc-msg");
    btn.disabled = true;
    try {
      const d = await call("POST", `/inbox/${enc(openKey)}/send-code`, { accountId });
      applyDetail(d, true);
      if (quick.code && !$("chat-text").value.trim()) { $("chat-text").value = quick.code; autosize(); }
      if (msgEl) msgEl.textContent = "✅ Código enviado al chat.";
      loadList();
    } catch (err) { if (msgEl) msgEl.textContent = "⚠️ " + err.message; }
    btn.disabled = false;
  }

  async function togglePick(kind) {
    const box = $("chat-pick");
    if (pickKind === kind) { pickKind = ""; box.hidden = true; return; }
    pickKind = kind; box.hidden = false;
    box.innerHTML = `<p class="feed-empty">Cargando…</p>`;
    const key = openKey;
    try {
      let rowsHtml = "";
      if (kind === "buy") {
        const d = await call("GET", "/catalog");
        rowsHtml = d.products.map(p => `<div class="sp-acc-row"><div class="sp-acc-main"><b>${esc(p.title)}</b><small>S/ ${esc(p.price)}</small></div><button type="button" class="sp-btn-ink sp-btn-sm" data-card="buy" data-platform="${esc(p.platform)}">🛒 Enviar cuadro</button></div>`).join("");
      } else {
        if (!detail || !detail.canTools) { box.hidden = true; pickKind = ""; note(NO_ACCOUNT); return; }
        const d = await call("GET", `/inbox/${enc(key)}/accounts`);
        rowsHtml = d.active.map(a => `<div class="sp-acc-row"><div class="sp-acc-main"><b>${esc(a.platformTag || a.platform)}</b><span>${esc(a.email)}</span><small>Vence ${esc(fmtDay(a.expiresAt))}</small></div><button type="button" class="sp-btn-ink sp-btn-sm" data-card="renew" data-platform="${esc(a.platform)}" data-email="${esc(a.email)}">🔄 Enviar cuadro</button></div>`).join("");
      }
      if (key !== openKey || pickKind !== kind) return;
      box.innerHTML = `<div class="sp-acc-head"><b>${kind === "buy" ? "Elige el servicio que verá el cliente para comprar" : "Elige la cuenta que verá el cliente para renovar"}</b><button type="button" class="sp-link" data-pick-close>Cerrar ✕</button></div>
        ${rowsHtml || `<p class="sp-acc-none">No hay nada que mostrar.</p>`}<p class="sp-acc-msg" id="chat-pick-msg"></p>`;
    } catch (err) { box.innerHTML = `<p class="feed-empty">${esc(err.message)}</p>`; }
  }

  async function sendCard(btn) {
    if (!openKey) return;
    btn.disabled = true;
    const msgEl = $("chat-pick-msg");
    try {
      const d = await call("POST", `/inbox/${enc(openKey)}/card`, { card: btn.dataset.card, platform: btn.dataset.platform, email: btn.dataset.email });
      applyDetail(d, true);
      if (msgEl) msgEl.textContent = "✅ Cuadro enviado al chat del cliente.";
      loadList();
    } catch (err) { if (msgEl) msgEl.textContent = "⚠️ " + err.message; }
    btn.disabled = false;
  }

  async function quickAction(kind) {
    if (!openKey || !detail) return;
    const ta = $("chat-text");
    if (kind === "welcome") {
      if (!quick.welcome) await loadQuick();
      ta.value = (ta.value.trim() ? ta.value.trim() + "\n" : "") + (quick.welcome || ""); autosize();
      ta.focus();
    } else if (kind === "account") {
      await toggleAccounts();
    } else if (kind === "code") {
      await toggleAccounts(true);
    } else if (kind === "renew" || kind === "buy") {
      await togglePick(kind);
    } else if (kind === "bye") {
      if (!quick.bye) await loadQuick();
      if (!confirm("¿Enviar la despedida y cerrar este chat?")) return;
      try {
        const text = ta.value.trim() || quick.bye;
        await call("POST", `/inbox/${enc(openKey)}/send`, { text, polish: false });
        ta.value = ""; autosize();
        applyDetail(await call("POST", `/inbox/${enc(openKey)}/close`, {}), true);
        loadList();
      } catch (err) { note("⚠️ " + err.message); }
    } else if (kind === "edit") {
      const f = $("chat-quick-edit");
      f.hidden = !f.hidden;
      if (!f.hidden) { await loadQuick(); f.querySelectorAll("[data-qe]").forEach(t => { t.value = quick[t.dataset.qe] || ""; }); }
    }
  }

  // ───────────── Imágenes: adjuntar, pegar, arrastrar, visor ─────────────
  const MAX_IMG = 6, MAX_BYTES = 700 * 1024 - 2048, MAX_SIDE = 1600;
  const OK_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  let pending = [];   // { blob, url }
  const NOT_IMG = "Solo se aceptan imágenes JPG, PNG, WebP o GIF.";

  function loadBitmap(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(NOT_IMG)); };
      img.src = url;
    });
  }
  const toBlob = (canvas, type, q) => new Promise(r => canvas.toBlob(r, type, q));

  // Reduce a ~1600 px y a menos de 700 KB (nginx deja pasar ~1 MB por petición).
  async function prepareImage(file) {
    if (!OK_TYPES.includes(file.type)) throw new Error(NOT_IMG);
    if (file.type === "image/gif") {
      if (file.size > MAX_BYTES) throw new Error("El GIF pesa más de 700 KB: usa una imagen más pequeña.");
      return file;
    }
    const img = await loadBitmap(file);
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) throw new Error(NOT_IMG);
    if (file.size <= MAX_BYTES && Math.max(w, h) <= MAX_SIDE) return file;
    let scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    for (let round = 0; round < 6; round++) {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      for (const q of [0.86, 0.72, 0.58]) {
        const b = await toBlob(c, "image/jpeg", q);
        if (b && b.size <= MAX_BYTES) return b;
      }
      scale *= 0.75;
    }
    throw new Error("No se pudo reducir esa imagen. Prueba con otra.");
  }

  function renderPreviews() {
    const box = $("chat-previews");
    box.hidden = !pending.length;
    box.innerHTML = pending.map((p, i) => `<span class="sca-prev"><img src="${esc(p.url)}" alt="Vista previa"><button type="button" data-rm="${i}" aria-label="Quitar imagen" title="Quitar">✕</button></span>`).join("");
  }
  function clearPending() {
    pending.forEach(p => URL.revokeObjectURL(p.url));
    pending = []; renderPreviews();
  }
  async function addFiles(files) {
    if (!openKey || !detail || !detail.canSend || detail.mode !== "chat") return;
    const list = Array.from(files || []);
    if (!list.length) return;
    const bad = list.filter(f => !OK_TYPES.includes(f.type));
    const good = list.filter(f => OK_TYPES.includes(f.type));
    let msg = bad.length ? `⚠️ ${bad.length === 1 ? "Ese archivo no es una imagen" : "Algunos archivos no son imágenes"}. ${NOT_IMG}` : "";
    for (const f of good) {
      if (pending.length >= MAX_IMG) { msg = `⚠️ Máximo ${MAX_IMG} imágenes por mensaje.`; break; }
      try {
        note("Preparando imagen…");
        const blob = await prepareImage(f);
        pending.push({ blob, url: URL.createObjectURL(blob) });
        renderPreviews();
      } catch (err) { msg = "⚠️ " + err.message; }
    }
    note(msg);
  }
  function imageFilesOf(dt) {
    if (!dt) return [];
    const out = [];
    if (dt.files && dt.files.length) for (const f of dt.files) out.push(f);
    else if (dt.items) for (const it of dt.items) { if (it.kind === "file") { const f = it.getAsFile(); if (f) out.push(f); } }
    return out;
  }

  // Visor dentro de la página
  let viewerList = [], viewerAt = 0;
  function showViewer() {
    $("sca-v-img").src = viewerList[viewerAt];
    $("sca-v-count").textContent = viewerList.length > 1 ? `${viewerAt + 1} / ${viewerList.length}` : "";
    $("sca-v-prev").hidden = $("sca-v-next").hidden = viewerList.length < 2;
  }
  function openViewer(src) {
    viewerList = Array.from($("chat-msgs").querySelectorAll("img[data-full]")).map(i => i.dataset.full);
    viewerAt = Math.max(0, viewerList.indexOf(src));
    $("sca-viewer").hidden = false; showViewer(); $("sca-v-close").focus();
  }
  function closeViewer() { $("sca-viewer").hidden = true; $("sca-v-img").removeAttribute("src"); }
  function stepViewer(d) { if (viewerList.length > 1) { viewerAt = (viewerAt + d + viewerList.length) % viewerList.length; showViewer(); } }

  // ───────────── Comandos «/» ─────────────
  const COMMANDS = [
    { cmd: "codigo", q: "code", label: "🔑 Códigos de las cuentas del cliente" },
    { cmd: "cuenta", q: "account", label: "📋 Ver las cuentas del cliente" },
    { cmd: "bienvenida", q: "welcome", label: "👋 Texto de bienvenida" },
    { cmd: "despedida", q: "bye", label: "🙏 Despedida y cerrar el chat" },
    { cmd: "renovar", q: "renew", label: "🔄 Cuadro «Renovar» para el cliente" },
    { cmd: "comprar", q: "buy", label: "🛒 Cuadro «Comprar» de un servicio" },
  ];
  let slashItems = [], slashAt = 0;
  const strip = x => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  function slashQuery() { const m = /^\/([a-záéíóúñ]*)$/i.exec($("chat-text").value); return m ? strip(m[1]) : null; }
  function hideSlash() { $("chat-slash").hidden = true; slashItems = []; }
  function updateSlash() {
    const q = slashQuery();
    if (q === null) { hideSlash(); return; }
    slashItems = COMMANDS.filter(c => c.cmd.startsWith(q));
    if (!slashItems.length) { hideSlash(); return; }
    slashAt = Math.min(slashAt, slashItems.length - 1);
    const box = $("chat-slash");
    box.hidden = false;
    box.innerHTML = slashItems.map((c, i) => `<button type="button" role="option" class="sca-slash-item${i === slashAt ? " on" : ""}" data-cmd="${c.cmd}"><b>/${c.cmd}</b><span>${esc(c.label)}</span></button>`).join("");
  }
  function runCommand(cmd) {
    const c = COMMANDS.find(x => x.cmd === cmd); if (!c) return;
    $("chat-text").value = ""; autosize(); hideSlash();
    const btn = document.querySelector(`#chat-quick [data-q="${c.q}"]`);
    if (btn && btn.disabled) { note(btn.title || "No disponible en esta conversación."); return; }
    quickAction(c.q);
  }

  // ───────────── Reportes y desbloqueos dentro del chat ─────────────
  function ticketById(id) {
    const it = detail && detail.timeline.find(x => x.t === "ticket" && String(x.ticket.id) === String(id));
    return it ? it.ticket : null;
  }
  const waUrl = (phone, text) => { let d = String(phone).replace(/\D/g, ""); if (d.length === 9) d = "51" + d; return "https://api.whatsapp.com/send?phone=" + d + (text ? "&text=" + encodeURIComponent(text) : ""); };

  function ticketMenu(t, btn) {
    const open = t.status !== "attended";
    const items = [];
    if (open && t.kind !== "codes") {
      items.push({ label: "Reactivada (misma cuenta)", icon: "♻️", onClick: () => actions().quickAction(t, "reactivated") });
      items.push({ label: "Tiene suscripción", icon: "✅", onClick: () => actions().quickAction(t, "active") });
      items.push({ separator: true });
    }
    const waPhone = t.wholesalerId ? (t.wholesalerPhone || t.clientPhone) : t.clientPhone;
    items.push({ label: t.wholesalerId ? "WhatsApp al mayorista" : "WhatsApp", icon: "💬", onClick: () => window.open(waUrl(waPhone, ""), "_blank", "noopener") });
    if (window.MP && typeof window.MP.menu === "function") window.MP.menu(btn, items, { title: "Más acciones" });
  }

  function ticketAction(act, id, btn) {
    const t = ticketById(id);
    const A = actions();
    if (!t || !A) return;
    if (act === "more") { ticketMenu(t, btn); return; }
    if (act === "acc") { tkAcc.has(t.id) ? tkAcc.delete(t.id) : tkAcc.add(t.id); renderTimeline(detail, false); return; }
    if (act === "reply") {
      if (tkReply.has(t.id)) tkReply.delete(t.id); else tkReply.set(t.id, "");
      renderTimeline(detail, false);
      const ta = $("chat-msgs").querySelector(`[data-tk-form="${t.id}"] textarea`); if (ta) ta.focus();
      return;
    }
    if (act === "reply-cancel") { tkReply.delete(t.id); renderTimeline(detail, false); return; }
    if (act === "replace") { A.openReplace(t); return; }
    if (act === "undo") { A.undoChange(t.undoId, (t.wholesalerId ? "el cliente " : "") + t.clientPhone, () => { if (window.LiordarkInbox) window.LiordarkInbox.refresh(); }); return; }
    if (act === "sys-solve") { A.quickAction(t, "solved"); return; }
    A.quickAction(t, act);
  }

  // ───────────── Arranque de los eventos de la pantalla ─────────────
  function wire() {
    if (!$("sx")) return;
    // Lista
    $("sx-list").addEventListener("click", e => { const r = e.target.closest("[data-key]"); if (r) openConv(r.dataset.key); });
    document.querySelectorAll("[data-sx-filter]").forEach(b => b.addEventListener("click", () => {
      filter = b.dataset.sxFilter;
      document.querySelectorAll("[data-sx-filter]").forEach(x => { const on = x === b; x.classList.toggle("active", on); x.setAttribute("aria-selected", on ? "true" : "false"); });
      loadList();
    }));
    let qt = null;
    $("sx-q").addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(() => { query = $("sx-q").value.trim(); loadList(); }, 250); });
    $("chat-back").addEventListener("click", closeConv);
    // Cabecera y contexto
    $("sx-accounts-btn").addEventListener("click", () => toggleAccounts());
    $("sx-badbar").addEventListener("click", e => { const bb = e.target.closest("[data-bad-act]"); if (bb) badAction(bb.dataset.badAct, bb.dataset.id, bb); });
    $("sx-more").addEventListener("click", e => {
      if (!detail || !window.MP || !window.MP.menu) return;
      const d = detail, items = [];
      if (d.hasOpenChat) items.push({ label: "Cerrar chat", icon: "✖️", onClick: closeCurrent });
      if (d.phone) {
        items.push({ label: "Copiar celular", icon: "📋", onClick: () => { try { navigator.clipboard.writeText(d.phone); actions() && actions().toast("📋 Celular copiado"); } catch { /* sin portapapeles */ } } });
        items.push({ label: "Abrir WhatsApp", icon: "💬", onClick: () => window.open(waUrl(d.phone, ""), "_blank", "noopener") });
      }
      if (!items.length) items.push({ label: "Sin acciones para esta conversación", icon: "·", disabled: true });
      window.MP.menu(e.currentTarget, items, { title: "Más acciones" });
    });
    try { if (localStorage.getItem("sx_ctx_fold") === "1") setCtxFold(true); } catch { /* sin almacenamiento */ }
    $("sx-ctx-toggle").addEventListener("click", () => setCtxFold(!$("sx-ctx").classList.contains("folded")));
    $("sx-summarize").addEventListener("click", async () => {
      if (!openKey) return;
      const key = openKey, b = $("sx-summarize");
      b.disabled = true; b.textContent = "🧠 Resumiendo…";
      try {
        const d = await call("POST", `/inbox/${enc(key)}/summary`, {});
        if (key === openKey) { headSig = ""; applyDetail(d, false); setCtxFold(false); }
      } catch (err) { note("⚠️ " + err.message); }
      b.disabled = false; b.textContent = "🧠 Resumir";
    });
    // Línea de tiempo: reportes, desbloqueos, imágenes
    const msgs = $("chat-msgs");
    msgs.addEventListener("click", e => {
      const im = e.target.closest("img[data-full]"); if (im) { openViewer(im.dataset.full); return; }
      const bb = e.target.closest("[data-bad-act]"); if (bb) { badAction(bb.dataset.badAct, bb.dataset.id, bb); return; }
      const tb = e.target.closest("[data-tk-act]");
      if (tb) { const card = tb.closest("[data-tk]"); ticketAction(tb.dataset.tkAct, tb.dataset.id || (card && card.dataset.tk), tb); return; }
      const ub = e.target.closest("[data-unlock-act]");
      if (ub && actions()) { ub.disabled = true; actions().decideUnlock(ub.dataset.id, ub.dataset.unlockAct === "approve").then(ok => { if (!ok) ub.disabled = false; }); }
    });
    msgs.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("img[data-full]")) { e.preventDefault(); openViewer(e.target.dataset.full); } });
    msgs.addEventListener("input", e => { const f = e.target.closest("[data-tk-form]"); if (f) tkReply.set(Number(f.dataset.tkForm), f.querySelector("textarea").value); });
    msgs.addEventListener("submit", async e => {
      const f = e.target.closest("[data-tk-form]"); if (!f) return;
      e.preventDefault();
      const t = ticketById(f.dataset.tkForm), ta = f.querySelector("textarea"), text = ta.value.trim();
      if (!t || !text || !actions()) return;
      const send = f.querySelector('button[type="submit"]'); send.disabled = true;
      try { await actions().replyToTicket(t, text); tkReply.delete(t.id); renderTimeline(detail, false); }
      catch (err) { note("⚠️ " + (err.message || "No se pudo enviar.")); send.disabled = false; }
    });
    // Composer
    $("chat-reply").addEventListener("submit", sendReply);
    const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    if (!coarse) $("chat-text").placeholder = "Escribe un mensaje… (Enter envía · «/» para comandos)";
    $("chat-text").addEventListener("keydown", e => {
      if (!$("chat-slash").hidden && slashItems.length) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); slashAt = (slashAt + (e.key === "ArrowDown" ? 1 : -1) + slashItems.length) % slashItems.length; updateSlash(); return; }
        if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); runCommand(slashItems[slashAt].cmd); return; }
        if (e.key === "Escape") { e.preventDefault(); hideSlash(); return; }
      }
      // Enter envía (Shift+Enter = salto de línea). En celular Enter es salto de línea y se usa ➤.
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !coarse) { e.preventDefault(); sendReply(); }
    });
    $("chat-text").addEventListener("input", () => { slashAt = 0; updateSlash(); autosize(); });
    $("chat-slash").addEventListener("mousedown", e => e.preventDefault());
    $("chat-slash").addEventListener("click", e => { const b = e.target.closest("[data-cmd]"); if (b) runCommand(b.dataset.cmd); });
    // Interruptor «Corregir con IA» (se recuerda en este navegador).
    try { $("chat-polish").checked = localStorage.getItem("sia_polish") !== "0"; } catch { /* sin almacenamiento */ }
    $("chat-polish").addEventListener("change", () => { try { localStorage.setItem("sia_polish", $("chat-polish").checked ? "1" : "0"); } catch { /* sin almacenamiento */ } });
    // ⚡ respuestas rápidas
    $("sx-quick-toggle").addEventListener("click", () => {
      const on = $("sx-quick-toggle").getAttribute("aria-expanded") !== "true";
      $("sx-quick-toggle").setAttribute("aria-expanded", on ? "true" : "false");
      $("chat-quick").hidden = !on;
      if (!on) $("chat-quick-edit").hidden = true;
    });
    // Imágenes: 📎, pegar y arrastrar.
    $("chat-attach").addEventListener("click", () => $("chat-file").click());
    $("chat-file").addEventListener("change", e => { addFiles(e.target.files); e.target.value = ""; });
    $("chat-previews").addEventListener("click", e => {
      const b = e.target.closest("[data-rm]"); if (!b) return;
      const [p] = pending.splice(Number(b.dataset.rm), 1); if (p) URL.revokeObjectURL(p.url);
      renderPreviews();
    });
    const pane = $("chat-detail");
    pane.addEventListener("paste", e => {
      const files = imageFilesOf(e.clipboardData).filter(f => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault(); addFiles(files);
    });
    let dragDepth = 0;
    const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    pane.addEventListener("dragenter", e => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; pane.classList.add("drag"); } });
    pane.addEventListener("dragover", e => { if (hasFiles(e)) e.preventDefault(); });
    pane.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) pane.classList.remove("drag"); });
    pane.addEventListener("drop", e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth = 0; pane.classList.remove("drag");
      addFiles(imageFilesOf(e.dataTransfer));
    });
    // Visor (se pasa al final de la página para que quede por encima del menú lateral)
    document.body.appendChild($("sca-viewer"));
    $("sca-v-close").addEventListener("click", closeViewer);
    $("sca-v-prev").addEventListener("click", () => stepViewer(-1));
    $("sca-v-next").addEventListener("click", () => stepViewer(1));
    $("sca-viewer").addEventListener("click", e => { if (e.target === $("sca-viewer") || e.target.id === "sca-v-count") closeViewer(); });
    document.addEventListener("keydown", e => {
      if ($("sca-viewer").hidden) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeViewer(); }
      else if (e.key === "ArrowLeft") stepViewer(-1);
      else if (e.key === "ArrowRight") stepViewer(1);
    }, true);
    // Cuadros comprar/renovar, cuentas, respuestas rápidas
    $("chat-pick").addEventListener("click", e => {
      if (e.target.closest("[data-pick-close]")) { pickKind = ""; $("chat-pick").hidden = true; return; }
      const b = e.target.closest("[data-card]"); if (b) sendCard(b);
    });
    $("chat-quick").addEventListener("click", e => { const b = e.target.closest("[data-q]"); if (b && !b.disabled) quickAction(b.dataset.q); });
    $("chat-accounts").addEventListener("click", e => {
      if (e.target.closest("[data-acc-close]")) { toggleAccounts(false); return; }
      const r = e.target.closest("[data-replace-ref]"); if (r) { replaceFromChat(r); return; }
      const b = e.target.closest("[data-sendcode]"); if (b) sendCode(Number(b.dataset.sendcode), b);
    });
    $("chat-quick-edit").addEventListener("submit", async e => {
      e.preventDefault();
      const replies = Array.from($("chat-quick-edit").querySelectorAll("[data-qe]")).map(t => ({ id: t.dataset.qe, text: t.value }));
      try {
        const r = await call("POST", "/quick-replies", { replies });
        quick = {}; r.replies.forEach(x => { quick[x.id] = x.text; });
        $("chat-quick-edit").hidden = true; note("✅ Textos guardados.");
      } catch (err) { note("⚠️ " + err.message); }
    });
    $("chat-quick-reset").addEventListener("click", async () => {
      try {
        const r = await call("POST", "/quick-replies", { reset: true });
        quick = {}; r.replies.forEach(x => { quick[x.id] = x.text; });
        $("chat-quick-edit").querySelectorAll("[data-qe]").forEach(t => { t.value = quick[t.dataset.qe] || ""; });
      } catch (err) { note("⚠️ " + err.message); }
    });
  }

  // Se llama desde boot() del panel, solo con la sesión iniciada: aquí empiezan las consultas.
  function start() {
    if (started || !$("sx")) return;
    started = true;
    loadQuick();
    loadList();
    // Cada 5 s: la lista y el chat abierto (si Soportes está a la vista). En otra pantalla, solo los contadores cada 30 s.
    setInterval(() => {
      if (document.hidden) return;
      if (viewVisible()) { idleTick = 0; loadList(); if (openKey) pollDetail(); }
      else if (++idleTick % 6 === 0) loadList();
    }, 5000);
  }

  function onLive() { if (!started) return; loadList(); if (openKey && viewVisible()) pollDetail(true); }
  function onShow() { if (!started) return; loadList(); if (openKey) pollDetail(true); }

  window.LiordarkInbox = { start, refresh, onLive, onShow };
  document.addEventListener("DOMContentLoaded", wire);
})();
