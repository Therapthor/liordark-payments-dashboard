import { Router, type Request, type Response } from "express";
import { adminState, saveConfig, activeDesign } from "../services/temporadas.service";

// ─────────────────────────────────────────────────────────────
// BANNERS POR TEMPORADA.
//   · /api/temporadas      (panel, con sesión de admin: requireAuth al montar)
//   · /api/store/banner    (tienda, público: SOLO el id del diseño activo)
// ─────────────────────────────────────────────────────────────

const router = Router();

router.get("/", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(adminState());
});

router.put("/", (req, res) => {
  saveConfig(req.body ?? {});
  res.json(adminState());
});

router.post("/reset-ranges", (_req, res) => {
  saveConfig({ resetRanges: true });
  res.json(adminState());
});

export default router;

/** Público y de solo lectura: ni fechas ni ajustes, solo el id del diseño. Caché corta. */
export function storeBannerHandler(_req: Request, res: Response): void {
  res.setHeader("Cache-Control", "public, max-age=120");
  res.json({ d: activeDesign().design });
}
