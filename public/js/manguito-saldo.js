// Configuración › Manguito Pro › Conexiones de IA: saldo ESTIMADO de Claude, ChatGPT y Gemini.
// El proveedor no da el saldo por API: el dueño anota lo que recargó y el panel resta el gasto medido.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const usd = n => "US$ " + (Number(n) || 0).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const LINKS = {
    claude: "https://platform.claude.com/settings/billing",
    openai: "https://platform.openai.com/settings/organization/billing/overview",
    gemini: "https://aistudio.google.com/apikey",
  };
  let data = null;

  async function call(method, path, body) {
    const res = await fetch("/api/manguito-admin" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.message || "No se pudo guardar.");
    return j;
  }

  function html(p, b) {
    let top;
    if (!b.tracked) {
      top = `<div class="mg2-bal-row"><b>Saldo estimado: sin anotar</b></div><p class="text-muted mg2-bal-sm">Anota cuánto recargaste y el panel llevará la cuenta.</p>`;
    } else {
      const pct = b.pct, cls = pct > 50 ? "ok" : pct >= 20 ? "mid" : "low";
      top = `<div class="mg2-bal-row"><b>Saldo estimado: ${usd(Math.max(0, b.leftUsd))}</b>` +
        (b.low ? `<span class="mgp-chip bad">⚠️ Recarga pronto</span>` : "") + `</div>` +
        `<div class="mg2-bar"><i class="${cls}" style="width:${pct.toFixed(0)}%"></i></div>` +
        `<p class="text-muted mg2-bal-sm">De ${usd(b.baseUsd)} anotados · gastado desde entonces ${usd(b.usedUsd)}</p>`;
    }
    return top + `<p class="mg2-bal-sm">Gastado hoy <b>${usd(b.todayUsd)}</b> · últimos 7 días <b>${usd(b.weekUsd)}</b></p>` +
      `<form class="mg2-bal-form" data-p="${p}" hidden>` +
      `<label>Monto recargado (US$)<input name="add" type="number" step="0.01" min="0" inputmode="decimal" placeholder="Ej. 20" /></label>` +
      `<label>Saldo que ves hoy en el proveedor (opcional, para ajustar)<input name="seen" type="number" step="0.01" min="0" inputmode="decimal" /></label>` +
      `<div class="mg2-bal-btns"><button class="btn-primary btn-sm" type="submit">Guardar</button><button class="btn-secondary btn-sm" type="button" data-cancel>Cancelar</button></div></form>` +
      `<button class="btn-secondary btn-sm" type="button" data-open="${p}">💰 Anotar recarga</button>` +
      `<p class="text-muted mg2-bal-sm">Estimado según el uso medido; el saldo exacto está en la <a href="${LINKS[p]}" target="_blank" rel="noopener">página del proveedor</a>.</p>` +
      `<p class="text-muted mg2-cmsg" data-bmsg role="status"></p>`;
  }

  function fill() {
    document.querySelectorAll("[data-bal]").forEach(el => {
      if (el.innerHTML.trim() || !data || !data[el.dataset.bal]) return;
      el.innerHTML = html(el.dataset.bal, data[el.dataset.bal]);
    });
  }
  // ── Barritas del menú (y de «Más» en el celular): cuánto le queda a cada IA ──
  const NAMES = { claude: "Claude", openai: "ChatGPT", gemini: "Gemini" };
  function sideRow(p, b) {
    const left = Math.max(0, b.leftUsd || 0);
    const text = b.empty ? "Sin saldo" : b.tracked ? usd(left) : "Anotar";
    const lvl = b.empty ? "low" : !b.tracked ? "none" : b.low ? "low" : b.pct > 50 ? "ok" : "mid";
    const pct = b.empty || !b.tracked ? 0 : Math.max(left > 0 ? 3 : 0, b.pct);
    return `<div class="ai-bal-item is-${lvl}" data-ia="${p}"><button type="button" class="ai-bal-row" aria-expanded="false" title="${b.tracked ? `Gastado hoy ${usd(b.todayUsd)} · 7 días ${usd(b.weekUsd)}` : "Anota cuánto saldo tienes"}">` +
      `<b>${NAMES[p]}</b><span>${text}</span><i class="ai-bal-bar"><i style="width:${pct.toFixed(0)}%"></i></i></button>` +
      `<form hidden><label>¿Cuánto saldo tienes ahora? (US$)<input name="seen" inputmode="decimal" autocomplete="off" placeholder="Ej. 20" /></label>` +
      `<div><button type="submit">Guardar</button><a href="${LINKS[p]}" target="_blank" rel="noopener">Recargar ↗</a></div><p role="status"></p></form></div>`;
  }
  function paintSide() {
    document.querySelectorAll("[data-ai-bal]").forEach(el => {
      if (!data || el.querySelector("form:not([hidden])")) return; // está anotando: no se le borra
      const html = `<p class="ai-bal-t">Saldo IA</p>` + Object.keys(NAMES).filter(p => data[p]).map(p => sideRow(p, data[p])).join("");
      if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; }
      el.hidden = false;
    });
  }
  document.addEventListener("click", e => {
    const row = e.target.closest(".ai-bal-row"); if (!row) return;
    const form = row.nextElementSibling, open = form.hidden;
    row.closest("[data-ai-bal]").querySelectorAll("form").forEach(f => { f.hidden = true; f.previousElementSibling.setAttribute("aria-expanded", "false"); });
    form.hidden = !open; row.setAttribute("aria-expanded", String(open));
    if (open) form.seen.focus(); else paintSide();
  });
  document.addEventListener("submit", async e => {
    const item = e.target.closest(".ai-bal-item"); if (!item) return;
    e.preventDefault();
    const f = e.target, msg = f.querySelector("p"), btn = f.querySelector("button");
    if (!f.seen.value.trim()) { msg.textContent = "Escribe el monto."; f.seen.focus(); return; }
    btn.disabled = true;
    try { const d = await call("POST", "/balance/" + item.dataset.ia, { seenUsd: f.seen.value.trim() }); f.hidden = true; refresh(d); }
    catch (err) { msg.textContent = err.message; btn.disabled = false; }
  });

  function refresh(d) {
    data = d;
    paintSide();
    document.querySelectorAll("[data-bal]").forEach(el => { el.innerHTML = ""; });
    fill();
  }
  async function load() { try { refresh(await call("GET", "/balance")); } catch { /* sin saldo */ } }

  function init() {
    const host = $("mg2-ai");
    if (!host) return false;
    new MutationObserver(fill).observe(host, { childList: true, subtree: true });
    host.addEventListener("click", e => {
      const o = e.target.closest("[data-open]");
      if (o) { const box = o.closest("[data-bal]"); box.querySelector("form").hidden = false; o.hidden = true; return; }
      if (e.target.closest("[data-cancel]")) { const box = e.target.closest("[data-bal]"); box.querySelector("form").hidden = true; box.querySelector("[data-open]").hidden = false; }
    });
    host.addEventListener("submit", async e => {
      const f = e.target.closest(".mg2-bal-form"); if (!f) return;
      e.preventDefault();
      const msg = f.closest("[data-bal]").querySelector("[data-bmsg]");
      try {
        refresh(await call("POST", "/balance/" + f.dataset.p, { rechargeUsd: f.add.value, seenUsd: f.seen.value }));
        const m = $("mg2-ai").querySelector(`[data-bal="${f.dataset.p}"] [data-bmsg]`); if (m) m.textContent = "✅ Anotado.";
      } catch (err) { if (msg) msg.textContent = "⚠️ " + err.message; }
    });
    load();
    return true;
  }
  // Se pone al día solo (sin tocar los formularios de Configuración).
  const poll = async () => { if (document.hidden) return; try { data = await call("GET", "/balance"); paintSide(); } catch { /* sin red o sin sesión */ } };
  setInterval(poll, 60000);
  document.addEventListener("mp:view", () => { if (!data) poll(); });
  let tries = 0;
  (function wait() { if (!init() && tries++ < 50) setTimeout(wait, 400); })();
})();
