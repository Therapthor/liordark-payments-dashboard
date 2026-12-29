import { Router } from "express";
import { deleteFran, franStatus, franTest, saveFran } from "../services/fran.service";
import { describeLookupError } from "../services/codes-lookup.service";

// PANEL > CONFIGURACIÓN > FranKorosu (Netflix Pin Panel). requireAuth al montar en
// index.ts. El usuario y la contraseña nunca vuelven al navegador.
const router = Router();

router.get("/", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(franStatus());
});

router.post("/credentials", (req, res) => {
  const r = saveFran(String(req.body?.user ?? ""), String(req.body?.password ?? ""), String(req.body?.pin ?? ""));
  if (!r.ok) return res.status(400).json({ message: r.message });
  res.json(franStatus());
});

router.delete("/credentials", (_req, res) => {
  deleteFran();
  res.json(franStatus());
});

let busy = false;
router.post("/test", async (req, res) => {
  if (busy) return res.status(409).json({ message: "Ya se está probando. Espera unos segundos." });
  busy = true;
  try { res.json({ ok: true, ...(await franTest(String(req.body?.email ?? ""))) }); }
  catch (err) { res.status(502).json({ ok: false, message: describeLookupError(err).message }); }
  finally { busy = false; }
});

export default router;
