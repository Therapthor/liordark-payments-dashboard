import { Router } from "express";
import { parseReminderToken, removeReminder } from "../services/live-schedule.service";

// «Quitar el recordatorio» de un directo programado. GET muestra un botón (así los
// escáneres de correo no quitan a nadie solos); POST confirma (también sirve el «un clic»).
const router = Router();

function page(title: string, body: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;background:#FFF8EC;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#2B1B0E}
.band{background:linear-gradient(135deg,#FFC93C,#FFB21A);padding:26px 16px 70px;text-align:center;font-weight:800;font-size:21px}
.card{max-width:440px;margin:-46px auto 40px;background:#fff;border-radius:26px;padding:28px 24px;box-shadow:0 18px 40px -24px rgba(43,27,14,.55);text-align:center}
h1{font-size:23px;margin:10px 0 8px}p{color:#8A6E4B;line-height:1.5;margin:0 0 18px}
button,a.btn{display:inline-block;border:0;background:#1F6B44;color:#fff;font-weight:800;font-size:16px;padding:14px 26px;border-radius:16px;text-decoration:none;cursor:pointer}
a.ghost{display:block;margin-top:14px;color:#1F6B44;font-weight:700;text-decoration:none}</style></head>
<body><div class="band">Manguitope 🥭</div><div class="card">${body}</div></body></html>`;
}

router.get("/:token", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!parseReminderToken(req.params.token)) {
    res.status(404).send(page("Enlace no válido", `<div style="font-size:40px">🤔</div><h1>Enlace no válido</h1><p>Este enlace no sirve o está incompleto.</p><a class="btn" href="https://liordark.com/">Ir a la tienda</a>`));
    return;
  }
  res.send(page("Quitar recordatorio", `<div style="font-size:40px">🔔</div><h1>¿Quitar el recordatorio?</h1><p>Ya no te avisaremos por correo de este directo.</p>
<form method="post" action="/directo/recordatorio/baja/${encodeURIComponent(req.params.token)}"><button type="submit">Sí, quitar recordatorio</button></form><a class="ghost" href="https://liordark.com/">No, volver a la tienda</a>`));
});

router.post("/:token", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const t = parseReminderToken(req.params.token);
  if (!t) { res.status(404).send(page("Enlace no válido", `<h1>Enlace no válido</h1>`)); return; }
  removeReminder(t.customerId, t.schedId);
  res.send(page("Listo", `<div style="font-size:40px">✅</div><h1>Recordatorio quitado</h1><p>Listo, ya no te avisaremos de este directo.</p><a class="btn" href="https://liordark.com/">Ir a la tienda</a>`));
});

export default router;
