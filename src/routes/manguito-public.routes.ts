import { Router } from "express";
import { publicStoreInfo } from "../services/manguito.service";
import { shareView, unlockShare, SHARE_TOKEN_RE } from "../services/manguito-share.service";
import { loginWithKey, clearKeyCookie } from "../services/manguito-keys.service";
import { checkKeyGuard, recordKeyFail } from "../services/manguito-key-guard.service";
import { clientIp } from "../services/security.service";

// ─────────────────────────────────────────────────────────────
// /api/store/ai-public — Manguito Pro SIN sesión: paquetes de créditos a la venta (para
// la tienda y la página de planes) y los links compartidos
// (liordark.com/manguito/s/<token>): cualquiera puede leerlos; los que
// tienen contraseña piden la contraseña primero.
// ─────────────────────────────────────────────────────────────

const router = Router();

router.get("/info", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=60");
  res.json(publicStoreInfo());
});

router.get("/share/:token", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  const v = shareView(String(req.params.token), true);
  if (!v) { res.status(404).json({ message: "Este link ya no existe o lo borraron." }); return; }
  res.json(v);
});

// Contraseña: máximo 8 intentos por link y por conexión cada 15 minutos.
const attempts = new Map<string, number[]>();
router.post("/share/:token/unlock", (req, res) => {
  const token = String(req.params.token);
  res.setHeader("Cache-Control", "no-store");
  if (!SHARE_TOKEN_RE.test(token)) { res.status(404).json({ message: "Este link ya no existe." }); return; }
  const key = token + "|" + clientIp(req);
  const now = Date.now();
  const list = (attempts.get(key) || []).filter(t => now - t < 15 * 60e3);
  if (list.length >= 8) { res.status(429).json({ message: "Demasiados intentos. Espera unos minutos." }); return; }
  const r = unlockShare(token, String(req.body?.password ?? ""));
  if (!r) { res.status(404).json({ message: "Este link ya no existe o lo borraron." }); return; }
  if (!r.ok) {
    list.push(now); attempts.set(key, list);
    if (attempts.size > 5000) attempts.clear();
    res.status(403).json({ message: "Contraseña incorrecta." });
    return;
  }
  attempts.delete(key);
  res.json(r);
});

// Entrar con la key que le dio su mayorista. Freno por conexión contra probar
// keys a lo loco: 4 fallos → 1 min, luego 10 min, 1 h, 6 h y bloqueo
// permanente (ver services/manguito-key-guard.service.ts).
router.post("/key-login", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const ip = clientIp(req);
  const blocked = checkKeyGuard(ip);
  if (blocked) { res.status(blocked.status).json({ message: blocked.message, blocked: true }); return; }
  const r = loginWithKey(req.body?.key, res);
  if (!r.ok) {
    const g = recordKeyFail(ip);
    if (g.block) { res.status(g.block.status).json({ message: g.block.message, blocked: true }); return; }
    res.status(r.status).json({ message: `${r.message} Te queda${g.left === 1 ? "" : "n"} ${g.left} intento${g.left === 1 ? "" : "s"}.` });
    return;
  }
  res.json({ ok: true });
});

router.post("/key-logout", (_req, res) => {
  clearKeyCookie(res);
  res.json({ ok: true });
});

export default router;
