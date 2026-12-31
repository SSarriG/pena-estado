import { respuesta } from "../lib/gh.js";
import { avisarGrupo } from "../lib/telegram.js";

const BASE = process.env.WEB_BASE || "https://pena-estado.vercel.app";

function eur(n) {
  return new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(n ?? 0);
}

export default async function handler(req, res) {
  const esCron = req.headers["x-vercel-cron"] === "1";
  const clave = process.env.CRON_CLAVE;
  if (!esCron && (!clave || req.query.clave !== clave)) {
    return respuesta(res, 401, { ok: false, error: "No" });
  }

  try {
    const r = await fetch(`${BASE}/api/estado`, { headers: { "Cache-Control": "no-cache" } });
    if (!r.ok) return respuesta(res, 502, { ok: false, error: `estado ${r.status}` });
    const d = await r.json();
    const mes = d.mes || {};
    const miembros = d.miembros || [];
    const faltan = miembros.filter((m) => m.estado !== "pagado");

    if (!faltan.length) return respuesta(res, 200, { ok: true, enviado: false, motivo: "no falta nadie" });

    const lineas = [
      `<b>Cuota de ${mes.etiqueta || ""}</b>`,
      `Han pagado ${miembros.length - faltan.length} de ${miembros.length}. Faltan ${faltan.length} (${eur(mes.pendiente)}).`,
      "Quien ya haya pagado, que lo diga en la página o aquí mismo y queda avisado.",
      "",
      `Quién ha pagado y quién falta: ${BASE}/cuota`,
      ...((d.sin_identificar || []).length ? [`Ingresos sin dueño: ${BASE}/ingresos`] : []),
    ];
    const enviado = await avisarGrupo(lineas.join("\n"));
    return respuesta(res, 200, { ok: true, enviado, faltan: faltan.length });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido mandar el aviso." });
  }
}
