import { Router } from "express";
import { listSupportTickets, countPendingSupportTickets, getSupportTicketById, listRepliesByTickets } from "../db/support-tickets.repository";
import {
  replyToTicket, setTicketInReview, resolveTicketActive, resolveTicketSolved, resolveTicketReactivated, replaceOptions, replaceTicketAccount, resetCodesForTicket,
  resolveTicketProviderRenewed,
} from "../services/support-reports.service";

// ─────────────────────────────────────────────────────────────
// PANEL > SOPORTES — reportes «sin suscripción» de liordark.com.
// requireAuth se aplica al montar en index.ts. En revisión / Tiene
// suscripción / Listo avisan al cliente solo en su campanita de la web;
// Reemplazar además devuelve el mensaje con los datos para WhatsApp.
// ─────────────────────────────────────────────────────────────

const router = Router();

router.get("/tickets", (_req, res) => {
  const tickets = listSupportTickets();
  const replies = listRepliesByTickets(tickets.map(t => t.id));
  res.json({ tickets: tickets.map(t => ({ ...t, replies: replies.get(t.id) ?? [] })), pendingCount: countPendingSupportTickets() });
});

router.get("/count", (_req, res) => {
  res.json({ pendingCount: countPendingSupportTickets() });
});

router.post("/tickets/:id/review", (req, res) => {
  const result = setTicketInReview(Number(req.params.id));
  if (!result) return res.status(404).json({ message: "Reporte no encontrado." });
  res.json(result);
});

router.post("/tickets/:id/active", (req, res) => {
  const result = resolveTicketActive(Number(req.params.id));
  if (!result) return res.status(404).json({ message: "Reporte no encontrado." });
  res.json(result);
});

router.post("/tickets/:id/solved", (req, res) => {
  const result = resolveTicketSolved(Number(req.params.id));
  if (!result) return res.status(404).json({ message: "Reporte no encontrado." });
  res.json(result);
});

// «♻️ Reactivada»: se reactivó la misma cuenta (no se cambia).
router.post("/tickets/:id/reactivated", (req, res) => {
  const result = resolveTicketReactivated(Number(req.params.id));
  if (!result) return res.status(404).json({ message: "Reporte no encontrado." });
  res.json(result);
});

// «✅ Ya la renové» (Spotify / Canva / Gemini): suma los días al cliente y le avisa.
router.post("/tickets/:id/provider-renewed", (req, res) => {
  const result = resolveTicketProviderRenewed(Number(req.params.id));
  if (!result.ok) return res.status(400).json({ message: result.message });
  res.json(result);
});

// Reporte de códigos del panel mayorista: restablece el límite del día.
router.post("/tickets/:id/reset-codes", (req, res) => {
  const result = resetCodesForTicket(Number(req.params.id));
  if (!result.ok) return res.status(400).json({ message: result.message });
  res.json(result);
});

// Responder un reporte con un mensaje (campanita + correo del cliente, o campanita del mayorista).
router.post("/tickets/:id/reply", (req, res) => {
  const result = replyToTicket(Number(req.params.id), String(req.body?.text ?? ""));
  if (!result.ok) return res.status(result.status).json({ message: result.message });
  res.status(201).json({ reply: result.reply });
});

router.get("/tickets/:id/replace-options", (req, res) => {
  const ticket = getSupportTicketById(Number(req.params.id));
  if (!ticket) return res.status(404).json({ message: "Reporte no encontrado." });
  res.json(replaceOptions(ticket));
});

router.post("/tickets/:id/replace", (req, res) => {
  const mode = req.body?.mode === "shared" ? "shared" : "fresh";
  const targetAccountId = Number(req.body?.targetAccountId);
  if (!targetAccountId) return res.status(400).json({ message: "Elige la cuenta de reemplazo." });
  const result = replaceTicketAccount(Number(req.params.id), mode, targetAccountId, String(req.body?.profileName ?? ""));
  if (!result.ok) return res.status(400).json({ message: result.message });
  res.json(result);
});

export default router;
