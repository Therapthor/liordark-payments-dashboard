import { Router } from "express";
import { messageContacts, parsePhones, sendClientMessage, validateMessage } from "../services/client-message.service";

// 📣 Mensaje a clientes (requiere sesión del panel).
const router = Router();

router.post("/contacts", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ contacts: messageContacts(parsePhones(req.body?.phones)) });
});

router.post("/email", async (req, res) => {
  const d = validateMessage(req.body);
  if ("error" in d) { res.status(400).json({ message: d.error }); return; }
  try { res.json({ results: await sendClientMessage(d) }); }
  catch (err: any) { res.status(502).json({ message: err?.message || "No se pudo enviar." }); }
});

export default router;
