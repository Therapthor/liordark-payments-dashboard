// Lista de códigos de una cuenta (tienda › Códigos y liordark.com/mis-codigos):
// todo lo que llegó en las últimas 24 h, con «hace cuánto», y «Actualizar»
// para buscar en el proveedor las veces que el cliente quiera.
//   CodigosLista.mount(el, cuenta, { call(path, method, body) })
(() => {
  const OLD_MS = 15 * 60000;   // los códigos de streaming duran unos 15 min
  const SHOWN = 4;             // el más nuevo + 3; el resto con «Ver más»
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const I = {
    refresh: '<path d="M20 11a8 8 0 0 0-14.3-4L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4L20 15"/><path d="M20 20v-5h-5"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="3"/><path d="M5 15V7a3 3 0 0 1 3-3h7"/>',
    ok: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7.5 8 6 8-6"/>',
    go: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
  };
  const ic = n => `<svg class="cl-ic" viewBox="0 0 24 24" aria-hidden="true">${I[n]}</svg>`;

  function ago(ms) {
    const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    if (!h && !m) return "hace un momento";
    return "hace " + [h ? h + " h" : "", m ? m + " min" : ""].filter(Boolean).join(" ");
  }
  const clock = iso => new Date(iso).toLocaleTimeString("es-PE", { timeZone: "America/Lima", hour: "numeric", minute: "2-digit" });
  const day = ymd => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || ""); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };

  async function copy(btn, text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const t = document.createElement("textarea");
      t.value = text; t.style.cssText = "position:fixed;opacity:0"; document.body.appendChild(t); t.select();
      try { document.execCommand("copy"); } finally { t.remove(); }
    }
    const before = btn.innerHTML;
    btn.classList.add("is-ok");
    btn.innerHTML = ic("ok") + (btn.classList.contains("cl-round") ? "" : "Copiado");
    setTimeout(() => { btn.classList.remove("is-ok"); btn.innerHTML = before; }, 1500);
  }

  function openMail(html, subject) {
    const d = document.createElement("dialog");
    d.className = "cl-mail";
    d.innerHTML = `<header><b>${esc(subject || "Correo")}</b><button type="button" class="cl-round" aria-label="Cerrar">✕</button></header><iframe sandbox="" title="Correo completo"></iframe>`;
    d.querySelector("iframe").srcdoc = html;
    d.querySelector("button").onclick = () => d.close();
    d.addEventListener("click", e => { if (e.target === d) d.close(); });
    d.addEventListener("close", () => d.remove());
    document.body.appendChild(d);
    d.showModal();
  }

  // Franja de cada plataforma: de oscuro a su color (con texto blanco siempre legible).
  const COLORS = [[/netflix/i, "#8E0A10", "#D40A14"], [/disney/i, "#0B2A6B", "#1B5FD0"], [/hbo|^max$/i, "#3B1480", "#7A35D6"], [/prime|amazon/i, "#0A3A5C", "#0B72A4"],
    [/crunchy/i, "#9C3200", "#C24A00"], [/spotify/i, "#0B5A2A", "#137C3B"], [/youtube/i, "#8E0A10", "#CC1519"], [/canva/i, "#4A22A8", "#7A2FD0"], [/gemini/i, "#1E3FA8", "#3A63D8"],
    [/chatgpt|openai|gpt/i, "#0A4F40", "#0E7A62"], [/claude/i, "#8A3A20", "#B4512F"], [/paramount/i, "#0A2F8C", "#0B58D6"], [/vix/i, "#9A3210", "#C0460F"]];
  const daysLeft = ymd => { const m = /^\d{4}-\d{2}-\d{2}/.exec(ymd || ""); return m ? Math.round((Date.parse(m[0]) - Date.parse(new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10))) / 864e5) : null; }; // hora de Lima
  function headHtml(acc) {
    const d = daysLeft(acc.expiresAt);
    return `<header class="cl-head"><div class="cl-who"><h3>${esc(acc.platform)}</h3><p>${esc(acc.email)}</p>${acc.profileName ? `<p>${/^perfil/i.test(acc.profileName) ? "" : "Perfil "}${esc(acc.profileName)}</p>` : ""}</div>
      ${d === null ? "" : `<div class="cl-days" title="Vence ${esc(day(acc.expiresAt))}">${d < 1 ? `<small>Vence</small><b class="is-word">hoy</b>` : `<b>${d}</b><small>${d === 1 ? "día" : "días"}</small>`}</div>`}</header>`;
  }

  function mount(el, acc, { call }) {
    if (acc.maintenance) {
      const mc = COLORS.find(([re]) => re.test(acc.platform));
      if (mc) { el.style.setProperty("--cl-a", mc[1]); el.style.setProperty("--cl-b", mc[2]); }
      el.classList.add("cl");
      el.reload = () => {};
      el.innerHTML = `${headHtml(acc)}<div class="cl-body"><div class="cl-empty cl-maint"><i aria-hidden="true">🛠️</i><b>Códigos en mantenimiento</b>
        <span>Estamos actualizando los códigos de esta cuenta. Vuelve en un rato.</span><span>Si ya tienes la sesión abierta en tu equipo, no la cierres: sigue funcionando normal.</span></div></div>`;
      return;
    }
    let data = null, key = "", all = false, action = "", options = null, busy = false, offset = 0, note = "", newId = 0;
    const now = () => Date.now() + offset;
    el.classList.add("cl");
    el.innerHTML = `
      ${headHtml(acc)}
      <div class="cl-opts" hidden></div>
      ${acc.is2fa ? "" : `<button type="button" class="cl-refresh">${ic("refresh")}<span>Actualizar</span></button>`}
      <p class="cl-status" role="status"></p>
      <div class="cl-body"><div class="cl-skel" aria-hidden="true"></div></div>`;
    const c = COLORS.find(([re]) => re.test(acc.platform));
    if (c) { el.style.setProperty("--cl-a", c[1]); el.style.setProperty("--cl-b", c[2]); }
    const $ = s => el.querySelector(s);
    const btn = $(".cl-refresh"), status = $(".cl-status"), body = $(".cl-body");

    const mailBtn = it => it.hasMail ? `<button type="button" class="cl-round" data-mail="${it.id}" aria-label="Ver el correo" title="Ver el correo">${ic("mail")}</button>` : "";
    const time = it => `<time data-at="${esc(it.at)}" title="Llegó a las ${esc(clock(it.at))}"></time>`;

    function heroHtml(it) {
      const old = it.expired || now() - Date.parse(it.at) > OLD_MS;
      const link = it.kind === "link";
      const main = it.autoApproved ? `<p class="cl-done">${ic("ok")} Ya lo aprobamos por ti</p>`
        : link ? (it.expired ? `<p class="cl-gone">Este enlace ya venció</p>`
          : `<a class="cl-go" href="${esc(it.value)}" target="_blank" rel="noopener noreferrer">${esc(it.label)}${ic("go")}</a>${it.denyUrl ? `<a class="cl-deny" href="${esc(it.denyUrl)}" target="_blank" rel="noopener noreferrer">No fui yo, rechazar</a>` : ""}`)
        : `<div class="cl-code"><output>${esc(it.value)}</output><button type="button" class="cl-copy" data-copy="${esc(it.value)}">${ic("copy")}Copiar</button></div>`;
      return `<section class="cl-hero${old ? " is-old" : ""}${it.id === newId ? " is-new" : ""}">
        <div class="cl-top"><span class="cl-tag">${old ? "Último que llegó" : "Más reciente"}</span>${time(it)}</div>
        ${main}
        <div class="cl-foot"><span>${esc(it.device ? "Pide entrar: " + it.device : it.subject || (link ? it.label : "Código de inicio de sesión"))}</span>${mailBtn(it)}</div>
        ${old && !it.autoApproved ? `<p class="cl-hint">Puede haber vencido. Pide uno nuevo en tu app y toca Actualizar.</p>` : ""}
      </section>`;
    }
    function rowHtml(it) {
      const link = it.kind === "link";
      return `<li><div class="cl-main"><b${link ? ' class="is-link"' : ""}>${esc(link ? it.label : it.value)}</b>${time(it)}</div>
        ${link ? (it.autoApproved ? `<span class="cl-pill">Aprobado</span>` : it.expired ? `<span class="cl-pill">Venció</span>`
          : `<a class="cl-round" href="${esc(it.value)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(it.label)}">${ic("go")}</a>`)
          : `<button type="button" class="cl-round" data-copy="${esc(it.value)}" aria-label="Copiar ${esc(it.value)}">${ic("copy")}</button>`}${mailBtn(it)}</li>`;
    }

    function paintTotp() {
      const t = data.totp;
      if (!t) { body.innerHTML = `<p class="cl-empty">Tu código lo entrega un asesor. Escríbenos por Soporte.</p>`; return; }
      body.innerHTML = `<section class="cl-hero"><div class="cl-top"><span class="cl-tag">Código 2FA</span><time data-until="${now() + t.secondsRemaining * 1000}"></time></div>
        <div class="cl-code"><output>${esc(t.value)}</output><button type="button" class="cl-copy" data-copy="${esc(t.value)}">${ic("copy")}Copiar</button></div>
        <div class="cl-foot"><span>Cambia solo cada 30 segundos</span></div></section>`;
    }

    function paint() {
      if (acc.is2fa) { paintTotp(); tick(); return; }
      const items = data.items;
      const k = JSON.stringify([items.map(i => [i.id, i.expired, i.autoApproved, i.hasMail, now() - Date.parse(i.at) > OLD_MS]), all, newId]);
      if (k !== key) {
        key = k;
        const rest = items.slice(1), shown = all ? rest : rest.slice(0, SHOWN - 1), left = rest.length - shown.length;
        body.innerHTML = !items.length
          ? `<div class="cl-empty"><svg viewBox="4 0 118 128" aria-hidden="true"><path d="M60 26 q2 -10 -2 -16" stroke="#6B3E14" stroke-width="5" stroke-linecap="round" fill="none"/><path d="M60 16 Q76 2 94 10 Q80 26 60 16Z" fill="#1F6B44"/><path d="M62 24 C92 22 112 48 110 78 C108 108 86 126 60 124 C32 122 12 100 14 72 C16 44 34 26 62 24Z" fill="#FFC93C"/><path d="M44 78 Q50 84 56 78 M68 78 Q74 84 80 78" stroke="#2B1B0E" stroke-width="3.6" stroke-linecap="round" fill="none"/><path d="M58 93 h8" stroke="#2B1B0E" stroke-width="3.2" stroke-linecap="round"/></svg>
             <b>Nada en las últimas 24 horas</b><span>Pide el código en tu app y toca Actualizar.</span></div>`
          : heroHtml(items[0]) + (rest.length ? `<ul class="cl-list">${shown.map(rowHtml).join("")}</ul>` : "") +
            (left > 0 ? `<button type="button" class="cl-more">Ver ${left} más</button>` : "");
      }
      tick();
    }

    function tick() {
      el.querySelectorAll("time[data-at]").forEach(t => { t.textContent = ago(now() - Date.parse(t.dataset.at)); });
      const u = el.querySelector("time[data-until]");
      if (u) { const s = Math.ceil((+u.dataset.until - now()) / 1000); u.textContent = "cambia en " + Math.max(0, s) + " s"; if (s <= 0 && !busy) load(); }
      if (!btn || !data) return;
      const on = busy || data.searching;
      btn.classList.toggle("is-busy", on);
      btn.lastElementChild.textContent = on ? "Buscando…" : "Actualizar";
      status.textContent = note || (on ? "Buscando códigos nuevos. Pídelo ahora en tu app si no lo hiciste."
        : data.problem ? "El proveedor está tardando. Vuelve a tocar Actualizar en un momento."
        : data.lastCheckAt ? "Revisado " + ago(now() - Date.parse(data.lastCheckAt)) : "");
    }

    function take(d) {
      const before = data;
      data = d; offset = Date.parse(d.serverNow) - Date.now();
      if (before && d.items.length && d.items[0].id !== (before.items[0] || {}).id) newId = d.items[0].id;
      paint();
    }
    async function load() {
      if (busy) return;
      busy = true;
      try { take(await call("/inbox")); }
      catch (err) { if (!data) body.innerHTML = `<p class="cl-empty">${esc(err.message || "Sin conexión. Intenta de nuevo.")}</p>`; }
      finally { busy = false; if (data) tick(); }
    }

    async function loadOptions() {
      const box = $(".cl-opts");
      box.hidden = false;
      box.innerHTML = `<p>Cargando opciones…</p>`;
      try { options = (await call("/options")).options || []; } catch { options = null; box.innerHTML = `<p>No pudimos cargar las opciones. Vuelve a entrar en un momento.</p>`; return; }
      box.innerHTML = options.length ? `<p>¿Qué necesitas?</p><div>${options.map(o => `<button type="button" data-opt="${esc(o.id)}" title="${esc(o.description || "")}">${esc(o.label)}</button>`).join("")}</div>`
        : `<p>No hay opciones disponibles ahora.</p>`;
    }

    async function refresh() {
      if (busy) return;
      if (acc.needsOption && !action) { note = "Elige primero qué necesitas."; tick(); return; }
      note = ""; busy = true; tick();
      try { take(await call("/refresh", "POST", { action })); }
      catch (err) { note = err.message || "Sin conexión. Intenta de nuevo."; }
      finally { busy = false; tick(); }
    }

    el.addEventListener("click", async e => {
      const b = e.target.closest("button");
      if (!b || !el.contains(b)) return;
      if (b === btn) return refresh();
      if (b.dataset.copy) return copy(b, b.dataset.copy);
      if (b.dataset.opt) {
        action = b.dataset.opt;
        el.querySelectorAll("[data-opt]").forEach(x => x.classList.toggle("is-on", x === b));
        return refresh();
      }
      if (b.classList.contains("cl-more")) { all = true; return paint(); }
      if (b.dataset.mail) {
        const it = data.items.find(i => String(i.id) === b.dataset.mail);
        b.disabled = true;
        try { openMail((await call("/mail/" + b.dataset.mail)).html, it && it.subject); }
        catch (err) { note = err.message || "No pudimos abrir el correo."; tick(); }
        b.disabled = false;
      }
    });

    // Un reloj por tarjeta: mueve los «hace…» y relee la lista (cada 2 s
    // mientras se busca, cada 30 s si no) solo si se está viendo.
    let beat = 0;
    const timer = setInterval(() => {
      if (!el.isConnected) return clearInterval(timer);
      if (document.hidden || !el.offsetParent) return;
      beat++;
      if (data) tick();
      if (!acc.is2fa && (data && data.searching ? beat % 2 === 0 : beat % 30 === 0)) load();
    }, 1000);

    el.reload = load;
    load();
    if (acc.needsOption) loadOptions();
  }

  window.CodigosLista = { mount };
})();
