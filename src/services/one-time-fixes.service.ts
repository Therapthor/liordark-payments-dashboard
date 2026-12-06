import { db } from "../db/db";
import { extendClientDate, limaToday } from "../db/brain-platforms";
import { getAviso, saveAviso, type AvisoTarget } from "../db/avisos.repository";
import crypto from "crypto";
import fs from "fs";
import path from "path";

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


// Dic-2026: aviso «Volvimos a WhatsApp» (diseño de nieve elegido por el
// dueño) en la tienda y en mayoristas, una vez al día durante 3 días.
function avisoWhatsapp(): string {
  const src = path.resolve(process.cwd(), "assets/one-time/aviso-whatsapp-nieve.jpg");
  if (!fs.existsSync(src)) return "sin cambios: falta la imagen";
  const buf = fs.readFileSync(src);
  const dir = path.resolve(process.cwd(), "data/avisos-media");
  fs.mkdirSync(dir, { recursive: true });
  const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 16);
  const ends = new Date(Date.parse(limaToday() + "T12:00:00Z") + 2 * 864e5).toISOString().slice(0, 10);
  const out: string[] = [];
  for (const target of ["store", "wholesale"] as AvisoTarget[]) {
    const name = `${target}-${hash}.jpg`;
    fs.writeFileSync(path.join(dir, name), buf);
    const prev = getAviso(target);
    saveAviso({
      ...prev, target, active: true,
      imageUrl: "/api/aviso-img/" + name, imagePublicId: "", imageW: 1080, imageH: 1350,
      title: "Volvimos a WhatsApp", buttonType: "link", productId: null,
      linkUrl: "https://wa.me/51963081436", buttonText: "Escribir por WhatsApp",
      frequency: "daily", endsOn: ends, rev: crypto.randomBytes(6).toString("hex"),
    });
    out.push(target);
  }
  return "aplicado: aviso en " + out.join(" y ") + " hasta el " + ends;
}

// Dic-2026: las cuentas de Veguita sin fuente de códigos usan la web de
// Veguita (la misma que ya tienen sus otras cuentas).
function veguitaSources(): string {
  const r = db.prepare(`
    UPDATE access_accounts SET code_source = 'vegamig_web', codes_enabled = 1, updated_at = datetime('now')
    WHERE LOWER(TRIM(COALESCE(provider, ''))) = 'veguita' AND COALESCE(code_source, '') = ''
      AND UPPER(TRIM(platform)) IN ('HBO', 'AMAZON', 'CRUNCHYROLL')
  `).run();
  return "aplicado: " + r.changes + " cuenta(s) de Veguita con la fuente web";
}

const FIXES: Record<string, () => string> = {
  "2026-12-renovaciones-891": fixRenewals891,
  "2026-12-aviso-whatsapp": avisoWhatsapp,
  "2026-12-veguita-fuente-web": veguitaSources,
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
