import { Router } from "express";
import {
  telegramStatus, saveToken, deleteToken, createLinkCode, sendTest, unlink, removeUser, setNotify,
} from "../services/telegram-ops.service";

// ─────────────────────────────────────────────────────────────
// PANEL > CONFIGURACIÓN > 📲 TELEGRAM (Liordark Ops). requireAuth al montar
// en index.ts. El token nunca se devuelve: solo sus últimos 4 caracteres.
// ─────────────────────────────────────────────────────────────

const router = Router();

router.get("/", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await telegramStatus());
});

router.post("/token", async (req, res) => {
  const r = await saveToken(String(req.body?.token ?? ""));
  if (!r.ok) return res.status(r.status).json({ message: r.message });
  res.json(await telegramStatus());
});

router.delete("/token", async (_req, res) => {
  deleteToken();
  res.json(await telegramStatus());
});

router.post("/link-code", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(createLinkCode());
});

router.post("/test", async (_req, res) => {
  const r = await sendTest();
  if (!r.ok) return res.status(400).json({ message: r.message });
  res.json({ ok: true });
});

router.post("/unlink", async (_req, res) => {
  unlink();
  res.json(await telegramStatus());
});

router.delete("/users/:id", async (req, res) => {
  removeUser(Number(req.params.id));
  res.json(await telegramStatus());
});

router.put("/notify", async (req, res) => {
  setNotify(req.body ?? {});
  res.json(await telegramStatus());
});

export default router;
