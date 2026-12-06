import { db } from "../db/db";
import { extendClientDate } from "../db/brain-platforms";

// ─────────────────────────────────────────────────────────────
// ARREGLOS DE DATOS DE UNA SOLA VEZ (corren al arrancar, quedan anotados)
//
// Cada arreglo revisa que los datos sigan EXACTAMENTE como se vieron al
// diagnosticar; si algo cambió, no toca nada y lo deja en el registro.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS one_time_fixes (
    name       TEXT PRIMARY KEY,
    result     TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

type Prof = { id: number; cp: string; ov: string | null; platform: string };

function prof(id: number): Prof | undefined {
  return db.prepare(`
    SELECT p.id, p.client_phone AS cp, p.expires_override AS ov, a.platform
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?
  `).get(id) as Prof | undefined;
}

// Dic-2026: dos renovaciones pagadas de Crunchyroll (01/12 y 05/12) de un
// cliente con 6 cuentas cayeron en una que vencía en enero (antes del
// arreglo de «a qué cuenta va la renovación»). Se le devuelven a las dos
// que vencían el 07/12 y se quitan los 60 días que no pagó la otra.
function fixRenewals891(): string {
  const ok = (p: Prof | undefined, ov: string) =>
    !!p && p.platform.toUpperCase().includes("CRUNCHYROLL") && String(p.cp).replace(/\D/g, "").endsWith("891") && p.ov === ov;
  const far = prof(983), a = prof(3249), b = prof(3250);
  if (!ok(far, "2027-03-03") || !ok(a, "2026-12-07") || !ok(b, "2026-12-07")) {
    return "sin cambios: los datos ya no coinciden (" + [far?.ov, a?.ov, b?.ov].join(", ") + ")";
  }
  const tx = db.transaction(() => {
    db.prepare(`UPDATE access_profiles SET expires_override = '2027-01-02', updated_at = datetime('now') WHERE id = 983`).run();
    const da = extendClientDate(3249, 30);
    const dbb = extendClientDate(3250, 30);
    return "aplicado: #983 → 2027-01-02, #3249 → " + da + ", #3250 → " + dbb;
  });
  return tx();
}

const FIXES: Record<string, () => string> = {
  "2026-12-renovaciones-891": fixRenewals891,
};

export function runOneTimeFixes(): void {
  for (const [name, fn] of Object.entries(FIXES)) {
    const done = db.prepare(`SELECT 1 FROM one_time_fixes WHERE name = ?`).get(name);
    if (done) continue;
    let result: string;
    try { result = fn(); } catch (err: any) { result = "error: " + String(err?.message || err).slice(0, 200); }
    db.prepare(`INSERT OR IGNORE INTO one_time_fixes (name, result) VALUES (?, ?)`).run(name, result);
    console.log("🛠️ Arreglo único " + name + ": " + result);
  }
}
