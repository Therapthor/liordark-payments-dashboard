import { Router } from "express";
import { customerFromUnsubToken, unsubscribePromos } from "../services/promo-mail.service";

// «Dejar de recibir promociones»: GET muestra la página con un botón (así los
// escáneres de correo no dan de baja a nadie solos); POST confirma (también
// sirve para «un clic» de Gmail/Apple Mail con el encabezado List-Unsubscribe).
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
  if (customerFromUnsubToken(req.params.token) === null) {
    res.status(404).send(page("Enlace no válido", `<div style="font-size:40px">🤔</div><h1>Enlace no válido</h1><p>Este enlace no sirve o está incompleto.</p><a class="btn" href="https://liordark.com/">Ir a la tienda</a>`));
    return;
  }
  res.send(page("Dejar de recibir promociones", `<div style="font-size:40px">📧</div><h1>¿Dejar de recibir promociones?</h1><p>Ya no te escribiremos para avisarte de ofertas. Seguirás recibiendo los correos de tus compras y cuentas.</p>
<form method="post" action="/promos/baja/${encodeURIComponent(req.params.token)}"><button type="submit">Sí, dejar de recibir</button></form><a class="ghost" href="https://liordark.com/">No, volver a la tienda</a>`));
});

router.post("/:token", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = customerFromUnsubToken(req.params.token);
  if (id === null) { res.status(404).send(page("Enlace no válido", `<h1>Enlace no válido</h1>`)); return; }
  unsubscribePromos(id);
  res.send(page("Listo", `<div style="font-size:40px">✅</div><h1>Ya no recibirás promociones</h1><p>Listo. Si cambias de opinión, avísanos por el soporte de la tienda.</p><a class="btn" href="https://liordark.com/">Ir a la tienda</a>`));
});

export default router;
