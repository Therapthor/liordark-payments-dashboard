import { Router } from "express";
import { smsAutoEnabled, smsAutoTemplate, renderSmsAuto, smsSegments, smsAutoLastRun, saveSmsAutoConfig, runSmsAutoReminders, SMS_AUTO_PROPOSALS } from "../services/sms-auto-reminder.service";
import axios from "axios";
import { env } from "../config/env";
import {
  listExpiringClients, markReminderSent, listProfilesRemindedOn, limaTodayISOLocal, addDaysISOLocal,
  listUnSmsRemindedExpiringClientsForDate, listExpiringClientsForDate, markSmsReminderSent,
} from "../db/access.repository";
import { recordReminderSent, setReminderRunStatus, listReminderRuns } from "../db/reminder-runs.repository";
import {
  startSmsReminderRun, recordSmsReminderCounts, finishSmsReminderRun,
  listSmsReminderRuns, logSmsReminderResult, listSmsReminderLogOn,
} from "../db/sms-reminder-runs.repository";
import { sendSms } from "../services/sms.service";
import { isInternalPhone } from "../utils/phone.util";
import { buildSmsReminderText, isNonRenewablePlatform } from "../services/sms-reminder-message.service";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { createSmsRenewalLink, cleanExpiredSmsRenewalLinks } from "../db/sms-renewal-links.repository";

const router = Router();

// Ventana de la tanda manual de recordatorios — exactamente 1 día de
// anticipación (vence mañana), ni más ni menos. Mismo valor que
// REMINDERS_WINDOW_DAYS en public/js/app.js.
const REMINDERS_WINDOW_DAYS = 1;

// ─────────────────────────────────────────────────────────────
// GET /api/renewals/expiring — clientes por vencer, para armar tandas de
// recordatorio MANUAL por WhatsApp (panel > Renovaciones). Reemplaza el
// aviso automático por WhatsApp Business API (dado de baja por Meta) —
// acá el admin arma tandas de 5 y las manda él mismo, espaciadas, para no
// repetir el patrón que causó el bloqueo.
// ─────────────────────────────────────────────────────────────

router.get("/expiring", (req, res) => {
  const days = Number(req.query.days ?? REMINDERS_WINDOW_DAYS);
  const clients = listExpiringClients(Number.isFinite(days) ? days : REMINDERS_WINDOW_DAYS, { exact: true });
  res.json({ clients });
});

router.post("/:profileId/mark-reminded", (req, res) => {
  const profileId = Number(req.params.profileId);
  if (!Number.isFinite(profileId)) {
    return res.status(400).json({ message: "profileId inválido." });
  }
  markReminderSent(profileId);

  // Corrida del día — se registra el envío y se recalcula si ya no queda
  // nadie pendiente (completa) o todavía falta gente (incompleta).
  const runDate = limaTodayISOLocal();
  recordReminderSent(runDate);
  const remaining = listExpiringClients(REMINDERS_WINDOW_DAYS, { exact: true }).length;
  setReminderRunStatus(runDate, remaining === 0 ? "complete" : "incomplete");

  res.json({ ok: true });
});

// ─────────────────────────────────────────────────────────────
// GET /api/renewals/runs — historial de corridas (panel > Renovaciones),
// una fila por día. Si hoy todavía no tiene ninguna tanda mandada, se
// agrega igual como "pending" para que siempre se vea el día de hoy.
// ─────────────────────────────────────────────────────────────

router.get("/runs", (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 14, 60);
  const runs = listReminderRuns(limit);
  const today = limaTodayISOLocal();
  if (!runs.some(r => r.runDate === today)) {
    runs.unshift({ runDate: today, sentCount: 0, status: "pending", lastSentAt: null, completedAt: null });
  }
  res.json({ runs });
});

router.get("/runs/:date/detail", (req, res) => {
  const date = String(req.params.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "Fecha inválida." });
  }
  res.json({ clients: listProfilesRemindedOn(date) });
});

// ─────────────────────────────────────────────────────────────
// GET /api/renewals/notifications
//
// Proxy en vivo a GET /api/dashboard/renewal-notifications del bot —
// solo para los contadores "Hoy: N enviados / M fallidos" (el detalle
// por día de "Corridas anteriores" ya no sale de acá, ver /runs arriba).
// ─────────────────────────────────────────────────────────────

router.get("/notifications", async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 200, 1000);
    const response = await axios.get(env.BOT_BASE_URL + "/api/dashboard/renewal-notifications", {
      params:  { limit },
      headers: { "x-dashboard-key": env.DASHBOARD_API_KEY },
      timeout: 10_000,
    });
    res.json({
      entries:     response.data?.entries ?? [],
      todaySent:   response.data?.todaySent ?? 0,
      todayFailed: response.data?.todayFailed ?? 0,
    });
  } catch (err: any) {
    console.error("❌ No se pudo obtener notificaciones de renovación del bot:", err?.response?.status || err?.message);
    res.status(502).json({ message: "No se pudo conectar con el bot." });
  }
});

// ─────────────────────────────────────────────────────────────
// SMS DE VENCIMIENTO (ClickLab/Infobip) — panel > Renovaciones > SMS.
// A diferencia de WhatsApp (tandas manuales por el bloqueador de
// pop-ups), acá es un solo POST: agrupa por celular, manda un SMS por
// cliente (todas sus cuentas por vencer en un solo mensaje) y deja
// registro de quién recibió qué para el historial.
// ─────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Solo números de Perú — 9 dígitos locales, o 11 con el prefijo 51. Un
// número de otro país (ej. Venezuela "58...") queda afuera del filtro acá
// mismo, antes de intentar mandarlo, para que nunca llegue a sendSms() y la
// tanda siga de corrido con el resto de clientes.
function isValidSmsPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  if (isInternalPhone(digits)) return false; // cliente solo-correo: nunca SMS
  return digits.length === 9 || (digits.length === 11 && digits.startsWith("51"));
}

// ClickLab/Infobip exige el código de país — un número de 9 dígitos
// guardado sin el 51 siempre fallaba al mandar el SMS.
function normalizeSmsPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.length === 9 ? "51" + digits : digits;
}

function groupExpiringByPhone(clients: { profileId: number; clientPhone: string; platform: string; platformTag: string }[]) {
  const map = new Map<string, typeof clients>();
  for (const c of clients) {
    const phone = normalizeSmsPhone(c.clientPhone);
    if (!map.has(phone)) map.set(phone, []);
    map.get(phone)!.push(c);
  }
  return [...map.entries()].map(([clientPhone, accounts]) => ({ clientPhone, accounts }));
}

// GET /sms/days — "Hoy" y "Mañana" con cuántos clientes están listos
// para cada uno (sin mandar nada) — corridas pendientes/hechas, para que
// el admin elija qué día mandar en vez de un solo botón para ambos.
router.get("/sms/days", (_req, res) => {
  const today = limaTodayISOLocal();
  const tomorrow = addDaysISOLocal(today, 1);
  // Los avisos salen solo 1 día antes: el mismo día que vence ya no se
  // puede renovar (ver renewalCheckout), así que no hay fila "Hoy".
  void today;
  const days = [
    { date: tomorrow, label: "Mañana" },
  ].map(d => {
    const clients = listUnSmsRemindedExpiringClientsForDate(d.date);
    const pendingCount = groupExpiringByPhone(clients).filter(g => isValidSmsPhone(g.clientPhone)).length;
    const totalCount = groupExpiringByPhone(listExpiringClientsForDate(d.date)).filter(g => isValidSmsPhone(g.clientPhone)).length;
    return { ...d, pendingCount, totalCount };
  });
  res.json({ days });
});

// GET /sms/days/:date/csv — mismo filtro que /sms/send, pero en vez de
// mandar nada arma el CSV listo para importar como público en una
// difusión de WhatsApp Business. El envío por SMS está en pausa (ver
// SMS_SEND_ENABLED en public/js/app.js) — esto es lo que lo reemplaza
// mientras tanto, sin tocar esa capacidad para cuando se vuelva a usar.
router.get("/sms/days/:date/csv", (req, res) => {
  const date = String(req.params.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "Fecha inválida." });
  }

  // Todos los que vencen ese día, aunque ya tengan SMS: es otro canal.
  const clients = listExpiringClientsForDate(date);
  const groups = groupExpiringByPhone(clients).filter(g => isValidSmsPhone(g.clientPhone));

  const lines = [
    "Ingresa el nombre completo y el número de teléfono de cada destinatario en una fila separada. Puedes añadir hasta 500 destinatarios a un público.",
    "",
    "Nombre completo,Número de teléfono",
    "",
    ...groups.map(g => {
      const tags = [...new Set(g.accounts.map(a => a.platformTag || a.platform))].join(" + ");
      return `"${tags}",+${g.clientPhone}`;
    }),
  ];

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="recordatorios-${date}.csv"`);
  res.send(lines.join("\n") + "\n");
});

// «📱 Probar SMS»: el dueño se manda un SMS de prueba a su propio número (máx. 5 al día).
const smsTests: number[] = [];
router.post("/sms/test", async (req, res) => {
  const digits = String(req.body?.phone ?? "").replace(/\D/g, "").replace(/^51(?=9\d{8}$)/, "");
  if (!/^9\d{8}$/.test(digits)) return res.status(400).json({ message: "Escribe un celular de 9 dígitos que empiece con 9." });
  const now = Date.now();
  while (smsTests.length && now - smsTests[0]! > 86400e3) smsTests.shift();
  if (smsTests.length >= 5) return res.status(429).json({ message: "Ya hiciste 5 pruebas hoy. Intenta mañana." });
  smsTests.push(now);
  const r = await sendSms("51" + digits, "Liordark: prueba de SMS. Si te llega, los SMS funcionan.");
  if (r.ok) return res.json({ ok: true, message: "✅ El proveedor aceptó el SMS. Debería llegarte en unos segundos." });
  res.status(502).json({ ok: false, message: "❌ El proveedor rechazó el SMS: " + String(r.error).replace(/\d{6,}/g, "(número)").slice(0, 200) });
});

// ── SMS automáticos (6 am · 3 días y 1 día antes) ──
router.get("/sms/auto", (_req, res) => {
  const template = smsAutoTemplate();
  const preview = (t: string) => ({ d3: renderSmsAuto(t, 3), d1: renderSmsAuto(t, 1), sms3: smsSegments(renderSmsAuto(t, 3)), sms1: smsSegments(renderSmsAuto(t, 1)) });
  res.json({
    enabled: smsAutoEnabled(), template, ...preview(template), lastRun: smsAutoLastRun(),
    proposals: SMS_AUTO_PROPOSALS.map(t => ({ template: t, ...preview(t) })),
  });
});

router.post("/sms/auto", (req, res) => {
  const r = saveSmsAutoConfig({ enabled: req.body?.enabled, template: req.body?.template });
  if (!r.ok) return res.status(400).json({ message: r.message });
  res.json({ ok: true });
});

// «Enviarme una prueba» con el mensaje automático (mismo tope de 5 al día que «📱 Probar SMS»).
router.post("/sms/auto/test", async (req, res) => {
  const digits = String(req.body?.phone ?? "").replace(/\D/g, "").slice(-9);
  if (!/^9\d{8}$/.test(digits)) return res.status(400).json({ message: "Escribe tu celular (9 dígitos, empieza con 9)." });
  const now = Date.now();
  while (smsTests.length && now - smsTests[0]! > 86400e3) smsTests.shift();
  if (smsTests.length >= 5) return res.status(429).json({ message: "Ya hiciste 5 pruebas hoy. Intenta mañana." });
  smsTests.push(now);
  const r = await sendSms("51" + digits, renderSmsAuto(smsAutoTemplate(), 3));
  if (r.ok) return res.json({ ok: true, message: "✅ Enviado. Así lo verán tus clientes 3 días antes." });
  res.status(502).json({ ok: false, message: "❌ El proveedor rechazó el SMS: " + String(r.error).replace(/\d{6,}/g, "(número)").slice(0, 200) });
});

// «Enviar ahora»: corre lo de hoy si a las 6 am no salió (no repite a quien ya se avisó).
router.post("/sms/auto/run", async (_req, res) => {
  const r = await runSmsAutoReminders({ force: true });
  if (!r.ran) return res.status(409).json({ message: r.reason === "ya está corriendo" ? "Ya se está enviando, espera un momento." : "No se pudo correr: " + (r.reason || "") });
  res.json({ ok: true, sent: r.sent, failed: r.failed });
});

router.post("/sms/send", async (req, res) => {
  const date = String(req.body?.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "Falta la fecha a mandar." });
  }

  const clients = listUnSmsRemindedExpiringClientsForDate(date);
  const groups = groupExpiringByPhone(clients).filter(g => isValidSmsPhone(g.clientPhone));

  if (groups.length === 0) {
    return res.json({ ok: true, sent: 0, failed: 0, message: "No hay clientes pendientes de SMS para ese día." });
  }

  const runDate = date;
  startSmsReminderRun(runDate);
  cleanExpiredSmsRenewalLinks();

  let sent = 0;
  let failed = 0;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];

    // Link de renovación directa — incluye TODAS las plataformas
    // renovables del grupo (un combo trae más de una); el cliente elige
    // cuál renovar al abrir el link. Las no renovables (ej. Youtube) no
    // entran al código porque esa pantalla no las acepta (se compran de
    // nuevo, no se "renuevan").
    const renewablePlatforms = group.accounts
      .filter(a => !isNonRenewablePlatform(a.platform))
      .map(a => a.platform);

    let renewUrl: string | undefined;
    if (renewablePlatforms.length > 0) {
      const code = createSmsRenewalLink(group.clientPhone, renewablePlatforms);
      renewUrl = `https://liordark.com/renovar.html?code=${code}`;
    }

    const text = buildSmsReminderText(group.accounts, renewUrl);
    const result = await sendSms(group.clientPhone, text);

    if (result.ok) {
      sent++;
      for (const account of group.accounts) {
        markSmsReminderSent(account.profileId);
        createCustomerNotification(group.clientPhone, "expiring", account.platform);
      }
      logSmsReminderResult({
        runDate, clientPhone: group.clientPhone,
        platforms: group.accounts.map(a => a.platform).join(", "),
        status: "sent", messageId: result.messageId,
      });
    } else {
      failed++;
      logSmsReminderResult({
        runDate, clientPhone: group.clientPhone,
        platforms: group.accounts.map(a => a.platform).join(", "),
        status: "failed", error: result.error,
      });
    }
    recordSmsReminderCounts(runDate, result.ok ? 1 : 0, result.ok ? 0 : 1);
    if (i < groups.length - 1) await sleep(300);
  }

  finishSmsReminderRun(runDate, failed > 0 ? "incomplete" : "complete");
  res.json({ ok: true, sent, failed });
});

router.get("/sms/runs", (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 14, 60);
  const runs = listSmsReminderRuns(limit);
  const today = limaTodayISOLocal();
  if (!runs.some(r => r.runDate === today)) {
    runs.unshift({ runDate: today, sentCount: 0, failedCount: 0, status: "pending", startedAt: null, completedAt: null });
  }
  res.json({ runs });
});

router.get("/sms/runs/:date/detail", (req, res) => {
  const date = String(req.params.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "Fecha inválida." });
  }
  res.json({ entries: listSmsReminderLogOn(date) });
});

export default router;
