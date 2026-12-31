/* ═════════════════════════════════════════════════════════════════
   MANGO PRO — orden de trabajo de cada vista («productive layout»)
   ─────────────────────────────────────────────────────────────────
   Cada tarjeta o fila muestra 1 acción principal + 2 secundarias; el
   resto pasa al menú «⋯» (los botones de siempre siguen en la página,
   ocultos, con su misma lógica). Lo que borra o libera va al menú, en rojo.
   ═════════════════════════════════════════════════════════════════ */
(() => {
  "use strict";
  const MP = window.MP;
  if (!MP || !MP.collapse) return;

  // ── Resumen: pedidos y renovaciones (✅ ❌ 🧹 a la vista, lo demás en «⋯») ──
  MP.collapse.register(".pending-order-actions", { keep: 3, menu: [".activation-replace-btn"] });

  // ── Soportes: «Reemplazar» + WhatsApp + Listo; lo demás en «⋯» ──
  MP.collapse.register(".soporte-actions", { keep: 2, prefer: ["a[href*='wa.me'], a[href*='whatsapp']", "[data-act='solved']"] });

  // ── Clientes: 2 acciones a la vista; Banear / Fraude / resto en «⋯» ──
  MP.collapse.register(".web-customer-actions", { keep: 3, prefer: [".web-customer-message-btn"] });

  // ── Mayoristas: «Ajustar saldo» y «Asignar cuenta» a la vista ──
  MP.collapse.register("#wholesalers-tbody .table-actions", { keep: 2, prefer: [".ws-adjust-btn", ".ws-assign-btn"] });
  MP.collapse.register("#wholesalers-queue-tbody td:last-child", { keep: 2 });

  // ── Listas tipo catálogo (Configuración, Renovaciones): 2 a la vista ──
  MP.collapse.register(".catalog-actions", { keep: 2, always: [".catalog-announce-btn"], prefer: [".provider-renewal-done-btn", ".provider-renewal-renew-btn", "[class*='toggle-btn']", "[class*='edit-btn']"] });

  // ── Accesos ──
  MP.collapse.register(".access-account-summary-actions", { keep: 3, always: [".access-trash"], prefer: [".access-open-code", ".access-provider-support", ".access-reset-expiry"] });
  MP.collapse.register(".access-account-actions", { keep: 2, always: [".access-message"], menu: [".access-copy-account", ".access-transfer"], prefer: [".access-replace-all", ".access-copy-credentials", ".access-renew-account", ".access-provider-renewed"] });
  MP.collapse.register(".access-row-actions", { keep: 4 });
  MP.collapse.register(".access-client-item-actions", { keep: 3, prefer: [".ws-main"] });
})();
