import { Router } from "express";
import { ozarkStatus, saveOzark, deleteOzark, ozarkTestConnection } from "../services/ozark.service";
import { describeLookupError } from "../services/codes-lookup.service";
import { ozarkInMaintenance, setOzarkMaintenance } from "../services/ozark-maintenance.service";
import { checkStockNow } from "../services/stock-watch.service";

// ─────────────────────────────────────────────────────────────
// PANEL > CONFIGURACIÓN > Ozark (sdnetpanel). requireAuth al montar en
// index.ts. La clave de API nunca vuelve al navegador: solo sus últimos 4 caracteres.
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
  const r = saveOzark(String(req.body?.apiKey ?? ""));
  if (!r.ok) return res.status(400).json({ message: r.message });
  res.json(status());
});

router.delete("/credentials", (_req, res) => {
  deleteOzark();
  res.json(status());
});

// Lee las opciones con la clave y compara nuestras cuentas con las asignadas en Ozark.
router.post("/test", async (_req, res) => {
  try {
    res.json({ ok: true, ...(await ozarkTestConnection()) });
  } catch (err) {
    res.status(502).json({ ok: false, message: describeLookupError(err).message });
  }
});

export default router;
