import { Router } from "express";
import { ozarkStatus, saveOzark, deleteOzark, ozarkTestConnection } from "../services/ozark.service";
import { describeLookupError } from "../services/codes-lookup.service";
import { ozarkInMaintenance, setOzarkMaintenance } from "../services/ozark-maintenance.service";
import { checkStockNow } from "../services/stock-watch.service";

// ─────────────────────────────────────────────────────────────
// PANEL > CONFIGURACIÓN > Ozark (sdnetpanel). requireAuth al montar en
// index.ts. El correo y la clave nunca vuelven al navegador: solo «configurado».
// ─────────────────────────────────────────────────────────────

const router = Router();
const status = () => ({ ...ozarkStatus(), maintenance: ozarkInMaintenance() });

// Mantenimiento: aviso en los enlaces de códigos y venta en pausa de sus cuentas.
router.post("/maintenance", (req, res) => {
  const accounts = setOzarkMaintenance(req.body?.on === true);
  checkStockNow();
  res.json({ ...status(), accounts });
});

router.get("/", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(status());
});

router.post("/credentials", (req, res) => {
  const r = saveOzark(String(req.body?.email ?? ""), String(req.body?.password ?? ""));
  if (!r.ok) return res.status(400).json({ message: r.message });
  res.json(status());
});

router.delete("/credentials", (_req, res) => {
  deleteOzark();
  res.json(status());
});

// Inicia sesión y cuenta servicios y opciones (sin correos ni datos de clientes).
router.post("/test", async (_req, res) => {
  try {
    res.json({ ok: true, ...(await ozarkTestConnection()) });
  } catch (err) {
    res.status(502).json({ ok: false, message: describeLookupError(err).message });
  }
});

export default router;
