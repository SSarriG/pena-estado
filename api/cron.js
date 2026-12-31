import { respuesta, normalizar } from "../lib/gh.js";
import { avisarGrupo } from "../lib/telegram.js";
import { leerPush, preferenciasDe, avisar, guardarPush } from "../lib/push.js";

const BASE = process.env.WEB_BASE || "https://pena-estado.vercel.app";

function eur(n) {
  return new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(n ?? 0);
}

/** A quién le toca recordatorio hoy por el móvil, y de qué. */
async function recordatorios(d) {
  try {
    const { datos, sha } = await leerPush();
    if (!datos.suscripciones.length) return { enviados: 0, motivo: "sin dispositivos" };
    const hoy = Date.now();
    const deudas = {};
    const sumar = (persona, texto) => {
      if (!persona) return;
      deudas[persona] = deudas[persona] ? [...deudas[persona], texto] : [texto];
    };

    // Quien ya ha dicho que ha pagado (aviso sin confirmar) NO recibe recordatorio: está pendiente del banco, no suyo.
    const avisados = new Set();
    const mes = d.mes || {};
    for (const m of d.miembros || []) {
      if (["avisado", "avisado_vencido"].includes(m.estado)) avisados.add(normalizar(m.nombre));
      if (m.estado !== "pagado" && Number(m.debe) > 0) sumar(m.nombre, `la cuota de ${mes.etiqueta || "este mes"} (${eur(m.debe)})`);
    }
    for (const b of d.botes || []) {
      if (b.cerrado) continue;
      for (const n of [...(b.avisados || []), ...(b.avisados_vencidos || [])]) avisados.add(normalizar(n));
      for (const detalle of b.miembros_detalle || []) {
        if (!detalle.pagado && Number(detalle.debe) > 0) sumar(detalle.nombre, `${b.nombre} (${eur(detalle.debe)})`);
      }
    }

    // Quien ya no debe nada vuelve al nivel 1 de la bronca (se limpia al guardar).
    const deben = new Set(Object.keys(deudas).map((n) => normalizar(n)));

    // El tono sube con cada recordatorio sin pagar. Solo para miembros de la Peña; a los invitados, neutro.
    const deLaPena = new Set((d.miembros || []).map((m) => normalizar(m.nombre)));
    const bronca = (nivel, personas) => {
      const euros = personas.join(" y ");
      if (nivel >= 3) return `MOROSO DE MIERDA. ${euros}. Que pagues, cabronazo, que das vergüenza ajena.`;
      if (nivel === 2) return `Paga ya, hijo de puta. Moroso. Siguen siendo ${euros}.`;
      return `Paga, cabrón. Debes ${euros}.`;
    };

    let enviados = 0;
    const cambios = {};
    for (const [persona, cosas] of Object.entries(deudas)) {
      const prefs = preferenciasDe(datos, persona);
      if (!prefs.recordatorio) continue;
      if (avisados.has(normalizar(persona))) continue;
      const ultimo = datos.enviado[`recordatorio:${normalizar(persona)}`];
      const dias = prefs.recordatorio_dias;
      if (ultimo && (hoy - new Date(ultimo).getTime()) / 86400000 < dias) continue;

      const clave = normalizar(persona);
      const esPena = deLaPena.has(clave);
      const nivel = esPena ? Math.min(3, (Number(datos.enviado[`nivel:${clave}`]) || 0) + 1) : 0;
      const aviso = esPena
        ? { titulo: nivel >= 3 ? "Último aviso" : "Te queda algo por pagar", cuerpo: bronca(nivel, cosas) }
        : { titulo: "Te queda algo por pagar", cuerpo: `Te falta ${cosas.join(" y ")}.` };

      const r = await avisar("recordatorio", persona, {
        ...aviso,
        url: "/cuota",
        etiqueta: "recordatorio",
        tipo: "recordatorio",
        urgencia: "low",
      });
      if (r.enviados) {
        enviados++;
        cambios[`recordatorio:${clave}`] = new Date().toISOString();
        if (esPena) cambios[`nivel:${clave}`] = nivel;
      }
    }

    // Un solo guardado, sobre lo que haya ahora en el repo (avisar() también escribe y cambia el sha).
    const frescos = await leerPush();
    let tocado = false;
    for (const clave of Object.keys(frescos.datos.enviado)) {
      if (!clave.startsWith("nivel:")) continue;
      if (!deben.has(clave.slice(6))) {
        delete frescos.datos.enviado[clave];
        tocado = true;
      }
    }
    if (Object.keys(cambios).length) {
      Object.assign(frescos.datos.enviado, cambios);
      tocado = true;
    }
    if (tocado) await guardarPush(frescos.datos, "Push: recordatorios del día", frescos.sha);
    return { enviados };
  } catch (e) {
    console.error("Recordatorios:", e.message);
    return { enviados: 0, error: e.message };
  }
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

    // Avisos al móvil: recordatorio a quien aún debe, cada X días según sus preferencias.
    // Va aparte del aviso al grupo: el del grupo sigue saliendo los días 10 y 20.
    const dia = new Date().getUTCDate();
    const push = await recordatorios(d);

    if (!faltan.length) return respuesta(res, 200, { ok: true, enviado: false, motivo: "no falta nadie", push });
    if (dia !== 10 && dia !== 20) return respuesta(res, 200, { ok: true, enviado: false, motivo: `hoy es ${dia}; el aviso al grupo sale los días 10 y 20`, push });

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
