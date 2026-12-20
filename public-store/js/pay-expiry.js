// ─────────────────────────────────────────────────────────────
// VENCIMIENTO DEL MONTO YAPE — compartido (tienda, Manguito Pro, mayoristas).
// El servidor manda cuánto le queda al monto (expiresInMs, relativo: no
// depende del reloj del celular). Acá solo se cuenta hacia atrás; al llegar
// a 0 (o al volver a la pestaña, porque el celular pausa los temporizadores)
// SE CONFIRMA CON EL SERVIDOR: si el pago llegó justo antes, gana el pago.
// ─────────────────────────────────────────────────────────────
(function () {
  "use strict";

  function fmt(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  // opts: { expiresInMs, onTick(leftMs), check(): Promise<{paid, expired, expiresInMs}>, onPaid(), onExpired() }
  function watch(opts) {
    let deadline = Date.now() + Math.max(0, Number(opts.expiresInMs) || 0);
    let stopped = false, checking = false, timer = null;

    function stop() {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("focus", wake);
    }

    async function confirm() {
      if (stopped || checking) return;
      checking = true;
      try {
        const r = await opts.check();
        if (stopped) return;
        if (r && r.paid) { stop(); opts.onPaid && opts.onPaid(r); return; }
        if (r && r.expired) { stop(); opts.onExpired && opts.onExpired(); return; }
        // El servidor dice que aún queda tiempo (reloj del celular adelantado): se re-ajusta.
        if (r && Number(r.expiresInMs) > 0) deadline = Date.now() + Number(r.expiresInMs);
      } catch (e) { /* sin red: se reintenta en el próximo segundo */ }
      finally { checking = false; }
    }

    function tick() {
      if (stopped) return;
      const left = deadline - Date.now();
      opts.onTick && opts.onTick(Math.max(0, left));
      if (left <= 0) confirm();
    }
    function wake() { if (!document.hidden) tick(); }

    timer = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("focus", wake);
    tick();
    return { stop, setLeft(ms) { deadline = Date.now() + ms; } };
  }

  window.PayExpiry = { fmt, watch };
})();
