import { setOzarkMaintenance } from "./ozark-maintenance.service";
import { db } from "../db/db";
import { runBrain } from "./brain.service";

// ─────────────────────────────────────────────────────────────
// REPARACIONES PUNTUALES DE DATOS — corren una sola vez al arrancar el
// panel (quedan anotadas en one_time_repairs con su resultado) y solo si
// todo sigue como cuando se detectó el problema; si no, no tocan nada.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS one_time_repairs (
    key     TEXT PRIMARY KEY,
    done_at TEXT NOT NULL DEFAULT (datetime('now')),
    result  TEXT NOT NULL DEFAULT ''
  );
`);

/** Corre `fn` una sola vez. Si falla o devuelve «pendiente: …» (falta un
 *  dato), no se anota y se vuelve a intentar en el próximo arranque. */
function once(key: string, fn: () => string): void {
  if (db.prepare(`SELECT 1 FROM one_time_repairs WHERE key = ?`).get(key)) return;
  let result: string;
  try { result = fn(); } catch (err: any) {
    console.error(`⚠️ Reparación «${key}» falló:`, err?.message);
    return;
  }
  if (!result.startsWith("pendiente:")) {
    db.prepare(`INSERT OR IGNORE INTO one_time_repairs (key, result) VALUES (?, ?)`).run(key, result);
  }
  console.log(`🔧 Reparación «${key}»: ${result}`);
}

/**
 * 24-nov-2026 — venta web de AMAZON (perfil 3909, orden …-184529db-…)
 * pagada por Yape a las 7:29 pm y liberada 8 min después con 🗑 en el panel
 * (el botón no pedía confirmación). Se le devuelve el perfil a su cliente
 * con la fecha que tuvo al comprar (30 días: 23-dic). El celular sale de la
 * orden pagada guardada en el panel, no del código.
 */
function restoreAmazonSale3909(): string {
  const PROFILE_ID = 3909;
  const ACCOUNT_ID = 1182;
  const prof = db.prepare(`
    SELECT p.client_phone AS phone, p.wholesaler_id AS wid, a.platform AS platform
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE p.id = ? AND p.account_id = ?
  `).get(PROFILE_ID, ACCOUNT_ID) as { phone: string; wid: number | null; platform: string } | undefined;
  if (!prof) return "el perfil ya no existe: no se toca nada";
  if (String(prof.platform).toUpperCase() !== "AMAZON") return "el perfil no es de AMAZON: no se toca nada";
  if (prof.phone || prof.wid !== null) return "el perfil ya tiene dueño: no se toca nada";

  // La orden pagada (la guarda el panel al sincronizar los Yape).
  const names = [...new Set((db.prepare(
    `SELECT order_name AS name FROM payments WHERE order_name LIKE '%-184529db-%'`,
  ).all() as { name: string }[]).map(o => o.name).filter(Boolean))];
  if (names.length > 1) return `hay ${names.length} órdenes parecidas: no se toca nada`;
  let orderRef = names[0] ?? "";
  let phone = "";
  const m = /^web-(\d{9,15})-184529db-\d{8}$/.exec(orderRef);
  if (m) phone = m[1];
  else {
    // Respaldo: el aviso «cuenta nueva» que dejó esa venta (si el cliente no lo borró).
    const acc = db.prepare(`SELECT email FROM access_accounts WHERE id = ?`).get(ACCOUNT_ID) as { email: string };
    const sales = db.prepare(`
      SELECT DISTINCT client_phone AS phone FROM customer_notifications
      WHERE type = 'new_account' AND UPPER(platform) = 'AMAZON' AND account_email = ?
        AND created_at BETWEEN '2026-11-24 00:25:00' AND '2026-11-24 00:35:00'
    `).all(acc.email) as { phone: string }[];
    if (sales.length !== 1) return `pendiente: no se encontró la orden (${sales.length})`;
    phone = sales[0].phone;
    orderRef = `web-${phone}-184529db-20261124`;
  }
  const d9 = phone.replace(/\D/g, "").slice(-9);
  if (d9.length !== 9) return "celular inválido: no se toca nada";

  const already = db.prepare(`
    SELECT 1 FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE UPPER(a.platform) = 'AMAZON' AND substr(p.client_phone, -9) = ?
  `).get(d9);
  if (already) return "el cliente ya tiene un perfil de AMAZON: no se toca nada";

  const r = db.prepare(`
    UPDATE access_profiles
    SET client_phone = ?, order_ref = ?, expires_override = '2026-12-23', plan_months = 1,
        pin_reset_pending = 0, updated_at = datetime('now')
    WHERE id = ? AND client_phone = '' AND wholesaler_id IS NULL
  `).run(phone, orderRef, PROFILE_ID);
  return r.changes ? "perfil devuelto a su cliente (vence 2026-12-23)" : "no se pudo actualizar";
}

/**
 * 25-nov-2026 — el dueño fijó los paquetes de créditos de Manguito Pro:
 * S/ 20 → US$ 50 y S/ 45 → US$ 100. Solo cambia si siguen los paquetes
 * de prueba de la primera versión (S/ 20 → US$ 4, S/ 50 → US$ 11…); si
 * ya los editó en el panel, no se tocan.
 */
function setManguitoCreditPacks(): string {
  const KEY = "ai_credit_packs";
  const row = db.prepare(`SELECT value FROM admin_settings WHERE key = ?`).get(KEY) as { value: string } | undefined;
  const NEW = JSON.stringify([{ priceSoles: 20, usd: 50 }, { priceSoles: 45, usd: 100 }]);
  if (!row) return "sin paquetes guardados: se usan los nuevos de fábrica";
  let packs: { priceSoles: number; usd: number }[] = [];
  try { packs = JSON.parse(row.value); } catch { return "paquetes ilegibles: no se tocan"; }
  const old = packs.length >= 1 && packs[0]?.priceSoles === 20 && packs[0]?.usd === 4 &&
    packs.every(p => (p.priceSoles === 20 && p.usd === 4) || (p.priceSoles === 50 && p.usd === 11) || (p.priceSoles === 100 && p.usd === 24));
  if (!old) return "ya editados en el panel: no se tocan";
  db.prepare(`UPDATE admin_settings SET value = ? WHERE key = ?`).run(NEW, KEY);
  return "paquetes cambiados a S/ 20 → US$ 50 y S/ 45 → US$ 100";
}

export function runOneTimeRepairs(): void {
  once("2026-11-24-amazon-3909", restoreAmazonSale3909);
  once("2026-11-25-manguito-packs", setManguitoCreditPacks);
  once("2026-11-25-manguito-venta", enableManguitoStore);
  once("2026-11-25-manguito-pausa-gratis", pauseManguitoFreeList);
  // El orden importa: primero paquetes y precios, luego se convierten los saldos.
  once("2026-12-19-manguito-x5-paquetes", setManguitoPacksX5);
  once("2026-12-19-manguito-x5-medios", setManguitoMediaPricesX5);
  once("2026-12-19-manguito-imagen-075", setManguitoImagePrices075);
  once("2026-12-19-manguito-imagen-065", () => { const r = db.prepare(`SELECT value FROM admin_settings WHERE key = 'mg_media_cfg'`).get() as { value: string } | undefined; let c: any = {}; try { c = r ? JSON.parse(r.value) : {}; } catch { return "ilegible"; } c.imageUsd = 0.65; db.prepare(`INSERT INTO admin_settings (key, value) VALUES ('mg_media_cfg', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(c)); return "imagen S/0.65"; });
  once("2026-12-19-manguito-abierto", () => { db.prepare(`INSERT INTO admin_settings (key, value) VALUES ('ai_maintenance', '0') ON CONFLICT(key) DO UPDATE SET value = '0'`).run(); return "Manguito Pro abierto (sin mantenimiento)"; });
  once("2026-12-19-manguito-x5-saldos", convertManguitoWalletsX5);
  once("2026-12-19-manguito-sin-lector", removeManguitoReaderRole);
  once("2026-12-19-manguito-antigua-apagada", disableLegacyManguitoKeys);
  once("2026-12-28-manguito-paquete-5", addManguitoPack5);
  // 24-dic-2026 — Ozark cambió su sistema de códigos: el dueño pidió ponerlo en mantenimiento.
  once("2026-12-24-ozark-mantenimiento", () => `Ozark en mantenimiento: ${setOzarkMaintenance(true)} cuenta(s) con la venta en pausa`);
  // 26-dic-2026 — costos reales que dio el dueño (la cuenta, al mes).
  once("2026-12-26-costos-capcut-netflix", () => {
    const set = db.prepare(`UPDATE catalog_products SET provider_cost = ? WHERE UPPER(TRIM(platform)) = ?`);
    return `CapCut 2.5: ${set.run("2.5", "CAPCUT PRO").changes} · Netflix 13: ${set.run("13", "NETFLIX PREMIUN").changes}`;
  });
  // 22-dic-2026 — VIX cuesta 1 USDT la cuenta de 5 (antes figuraba 0.8).
  once("2026-12-22-vix-costo-1", () => {
    const n = db.prepare(`UPDATE catalog_products SET provider_cost = '1' WHERE UPPER(TRIM(platform)) = 'VIX' AND provider_cost IN ('', '0.8')`).run().changes;
    return n ? "VIX: costo de proveedor 1 USDT" : "VIX: costo editado en el panel, no se toca";
  });
  // 20-dic-2026 — el dueño quitó las tareas «¿Cambiar PIN?» y «Cambiar contraseña»:
  // los perfiles que esperaban PIN vuelven a la venta y las cuentas dejan de pedir cambio.
  // 21-dic-2026 — el dueño pidió corregir la corrida de hoy: se corre el cerebro una vez
  // (igual que «Correr ahora») para que el reacomodo pase a compartir en cuentas usadas a
  // los clientes de pocos días que quedaron en cuentas nuevas.
  once("2026-12-21-reacomodo-compartidos", () => {
    const plan = runBrain("manual");
    const shared = plan.moves.filter(m => (m.reason || "").includes("compartido")).length;
    return `${plan.moves.length} mudanza(s) · ${shared} a perfil compartido`;
  });
  once("2026-12-20-sin-tareas-pin-clave", () => {
    const p = db.prepare(`UPDATE access_profiles SET pin_reset_pending = 0 WHERE pin_reset_pending = 1`).run().changes;
    const c = db.prepare(`UPDATE access_accounts SET password_change_pending = 0 WHERE password_change_pending = 1`).run().changes;
    return `${p} perfil(es) vuelven a la venta · ${c} cuenta(s) sin cambio de contraseña pendiente`;
  });
}

/** 28-dic-2026 — el dueño pidió un paquete de S/ 5; va al final para no mover la posición de los otros. */
function addManguitoPack5(): string {
  const row = db.prepare(`SELECT value FROM admin_settings WHERE key = 'ai_credit_packs'`).get() as { value: string } | undefined;
  if (!row) return "sin paquetes guardados: se usan los de fábrica";
  let packs: any;
  try { packs = JSON.parse(row.value); } catch { return "paquetes ilegibles: no se tocan"; }
  if (!Array.isArray(packs) || packs.length >= 6) return "no hay espacio para otro paquete: no se tocan";
  if (packs.some(p => p?.priceSoles <= 5)) return "ya había un paquete de S/ 5 o menos";
  packs.push({ priceSoles: 5, usd: 5 });
  db.prepare(`UPDATE admin_settings SET value = ? WHERE key = 'ai_credit_packs'`).run(JSON.stringify(packs));
  return "paquete de S/ 5 agregado";
}

/** 19-dic-2026 — se quitó el rol «lector»: todas las claves quedan como normales. */
function removeManguitoReaderRole(): string {
  const row = db.prepare(`SELECT value FROM admin_settings WHERE key = 'ai_credentials'`).get() as { value: string } | undefined;
  if (!row) return "sin claves guardadas";
  let list: any[];
  try { list = JSON.parse(row.value); } catch { return "claves ilegibles: no se tocan"; }
  if (!Array.isArray(list)) return "claves ilegibles: no se tocan";
  let n = 0;
  for (const c of list) if (c && c.reader) { c.reader = false; n++; }
  if (n) db.prepare(`UPDATE admin_settings SET value = ? WHERE key = 'ai_credentials'`).run(JSON.stringify(list));
  return `${n} clave(s) dejaron de ser lector`;
}

/** 19-dic-2026 — el dueño cobra 5 veces el costo real: paquetes nuevos (1 crédito ≈ S/ 3.80). */
function setManguitoPacksX5(): string {
  const set = db.prepare(`INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  set.run("ai_credit_packs", JSON.stringify([{ priceSoles: 10, usd: 10 }, { priceSoles: 20, usd: 20 }, { priceSoles: 50, usd: 50 }, { priceSoles: 100, usd: 100 }, { priceSoles: 200, usd: 200 }]));
  set.run("ai_exchange_rate", "3.8");
  return "paquetes en soles S/10, 20, 50, 100, 200 (saldo = lo que paga) y tipo de cambio 3.8";
}

/** 19-dic-2026 — precios de imagen/video nuevos, solo si siguen los viejos (imagen US$2, video US$10). */
function setManguitoMediaPricesX5(): string {
  const row = db.prepare(`SELECT value FROM admin_settings WHERE key = 'mg_media_cfg'`).get() as { value: string } | undefined;
  if (!row) return "sin config de medios guardada: se usan los nuevos de fábrica";
  let cfg: any;
  try { cfg = JSON.parse(row.value); } catch { return "config de medios ilegible: no se toca"; }
  if (cfg.imageUsd === 2 && cfg.videoUsd === 10) { cfg.imageUsd = 0.65; cfg.videoUsd = 12.15; }
  if (cfg.imageHdUsd === undefined) cfg.imageHdUsd = 2.55;
  if (cfg.readInPerM === 1) cfg.readInPerM = 0.5; // ahora es el costo real, no el precio
  db.prepare(`UPDATE admin_settings SET value = ? WHERE key = 'mg_media_cfg'`).run(JSON.stringify(cfg));
  return "precios de medios: imagen S/0.65, HD S/2.55, video S/12.15";
}

/** 19-dic-2026 — saldos de Manguito Pro: US$ → soles (÷10 × 3.8; el monedero ahora es en soles). */
function convertManguitoWalletsX5(): string {
  const tx = db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS ai_wallet_conversion (
      customer_id INTEGER NOT NULL, old_usd REAL NOT NULL, new_usd REAL NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')))`);
    const rows = db.prepare(`SELECT customer_id AS id, credits_usd AS usd FROM ai_wallets WHERE credits_usd > 0`).all() as { id: number; usd: number }[];
    const ins = db.prepare(`INSERT INTO ai_wallet_conversion (customer_id, old_usd, new_usd) VALUES (?, ?, ?)`);
    const upd = db.prepare(`UPDATE ai_wallets SET credits_usd = ?, credits_ref = ROUND(credits_ref / 10 * 3.8, 2) WHERE customer_id = ?`);
    let before = 0, after = 0;
    for (const r of rows) {
      const nu = Math.round(r.usd / 10 * 3.8 * 100) / 100;
      ins.run(r.id, r.usd, nu); upd.run(nu, r.id);
      before += r.usd; after += nu;
    }
    return `${rows.length} monederos: total ${before.toFixed(2)} → ${after.toFixed(2)}`;
  });
  return tx();
}

/** 25-nov-2026 — el dueño pidió quitarse el acceso gratis por ahora para ver
 *  cómo compra un cliente. La lista no se borra: se pausa (se reactiva en
 *  el panel con «Pausar el acceso gratis»). */
function pauseManguitoFreeList(): string {
  db.prepare(`INSERT INTO admin_settings (key, value) VALUES ('ai_free_paused', '1') ON CONFLICT(key) DO UPDATE SET value = '1'`).run();
  return "acceso gratis de la lista en pausa";
}

/** 25-nov-2026 — el dueño pidió publicar Manguito Pro a la venta en la tienda. */
function enableManguitoStore(): string {
  db.prepare(`INSERT INTO admin_settings (key, value) VALUES ('ai_store_enabled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'`).run();
  return "Manguito Pro a la venta en la tienda";
}

/** 19-dic-2026 — el dueño dejó de usar la API antigua (intermediario): queda desactivada (se reactiva en el panel). */
function disableLegacyManguitoKeys(): string {
  const row = db.prepare(`SELECT value FROM admin_settings WHERE key = 'ai_credentials'`).get() as { value: string } | undefined;
  if (!row) return "sin claves guardadas";
  let list: any[];
  try { list = JSON.parse(row.value); } catch { return "claves ilegibles: no se tocan"; }
  if (!Array.isArray(list)) return "claves ilegibles: no se tocan";
  let n = 0;
  for (const c of list) if (c && c.baseUrl && c.enabled) { c.enabled = false; n++; }
  if (n) db.prepare(`UPDATE admin_settings SET value = ? WHERE key = 'ai_credentials'`).run(JSON.stringify(list));
  return `${n} clave(s) antigua(s) desactivada(s)`;
}

/** 19-dic-2026 — el dueño subió las imágenes: normal S/ 0.75 y HD S/ 2.80 (gpt-image-1 cuesta más). */
function setManguitoImagePrices075(): string {
  const row = db.prepare(`SELECT value FROM admin_settings WHERE key = 'mg_media_cfg'`).get() as { value: string } | undefined;
  let cfg: any = {};
  if (row) { try { cfg = JSON.parse(row.value); } catch { return "config de medios ilegible: no se toca"; } }
  cfg.imageUsd = 0.75; cfg.imageHdUsd = 2.8;
  db.prepare(`INSERT INTO admin_settings (key, value) VALUES ('mg_media_cfg', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(cfg));
  return "imagen S/0.75, HD S/2.80";
}
