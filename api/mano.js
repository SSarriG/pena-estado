import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, respuesta, hoyIso, resolverPersona, cargarAlias } from "../lib/gh.js";
import { avisar } from "../lib/push.js";

const CABECERA_CUOTAS = ["mes", "persona", "importe", "fecha_pago", "medio", "nota"];
const CABECERA_PAGOS = ["fecha", "persona", "importe", "medio", "recibido_por", "nota"];

async function leerCuerpo(req) {
  const trozos = [];
  for await (const t of req) trozos.push(t);
  try {
    return JSON.parse(Buffer.concat(trozos).toString("utf8") || "{}");
  } catch {
    return null;
  }
}

function numero(valor) {
  const n = Number(String(valor ?? "").replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export default async function handler(req, res) {
  await cargarAlias();
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const nombre = (cuerpo.persona || "").toString().trim();
  const importe = numero(cuerpo.importe);
  const recibido = (cuerpo.recibido_por || "").toString().trim();
  const bote = (cuerpo.bote || "").toString().trim();
  let periodo = (cuerpo.periodo || "").toString().trim();

  if (!nombre) return respuesta(res, 400, { ok: false, error: "¿Quién ha pagado?" });
  if (importe === null || importe <= 0) return respuesta(res, 400, { ok: false, error: "El importe no es válido." });
  if (!recibido) return respuesta(res, 400, { ok: false, error: "Falta quién lo ha recibido." });

  try {
    const configF = await leerFichero("config.json");
    const config = configF ? JSON.parse(configF.texto) : {};
    const miembros = (config.miembros || []).map((m) => m.toString().trim()).filter(Boolean);

    if (!bote) {
      if (!periodo) {
        const estadoF = await leerFichero("estado.json");
        if (estadoF) {
          try {
            const e = JSON.parse(estadoF.texto);
            if (e.mes && e.mes.id) periodo = e.mes.id;
          } catch {}
        }
      }
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) return respuesta(res, 400, { ok: false, error: "El mes no es válido." });

      const persona = resolverPersona(miembros, nombre);
      if (!persona) return respuesta(res, 400, { ok: false, error: `No encuentro a «${nombre}» entre los miembros.` });

      const f = await leerFichero("datos/cuotas.csv");
      const filas = f ? analizarCsv(f.texto) : [];
      const cabecera = filas[0] && filas[0].length >= 6 ? filas[0] : CABECERA_CUOTAS;
      const cuerpoFilas = filas[0] && filas[0].length >= 6 ? filas.slice(1) : [];
      cuerpoFilas.push([periodo, persona, importe.toFixed(2), hoyIso(), "mano", `en mano, lo recibió ${recibido}`]);
      await escribirFichero("datos/cuotas.csv", escribirCsv(CABECERA_CUOTAS, cuerpoFilas), `Pago en mano: ${persona} ${importe.toFixed(2)} EUR (${periodo})`, f ? f.sha : undefined);
      await avisar("pago", persona, {
        titulo: "Pago confirmado",
        cuerpo: `${importe.toFixed(2).replace(".", ",")} € de la cuota de ${periodo}.`,
        url: "/cuota",
        etiqueta: "pago-cuota",
        tipo: "pago",
      }).catch((e) => console.error("Push:", e.message));
      return respuesta(res, 200, {
        ok: true,
        mensaje: `Apuntado: ${persona}, ${importe.toFixed(2).replace(".", ",")} € de ${periodo}, en mano (lo recibió ${recibido}).`,
      });
    }

    const fichaF = await leerFichero(`botes/${bote}.json`);
    if (!fichaF) return respuesta(res, 404, { ok: false, error: "Ese bote no existe." });
    const ficha = JSON.parse(fichaF.texto);
    const delBote = (ficha.miembros || []).map((m) => m.toString().trim());
    const persona = resolverPersona(delBote, nombre);
    if (!persona) return respuesta(res, 400, { ok: false, error: `No encuentro a «${nombre}» en ese bote.` });

    const p = await leerFichero(`botes/${bote}.csv`);
    const filas = p ? analizarCsv(p.texto) : [];
    const cabecera = filas[0] && filas[0].length >= 4 ? filas[0] : CABECERA_PAGOS;
    const cuerpoFilas = filas[0] && filas[0].length >= 4 ? filas.slice(1) : [];
    cuerpoFilas.push([hoyIso(), persona, importe.toFixed(2), "mano", recibido, ""]);
    await escribirFichero(`botes/${bote}.csv`, escribirCsv(CABECERA_PAGOS, cuerpoFilas), `Pago en mano en ${ficha.nombre || bote}: ${persona} ${importe.toFixed(2)} EUR`, p ? p.sha : undefined);
    await avisar("pago", persona, {
      titulo: "Pago confirmado",
      cuerpo: `${importe.toFixed(2).replace(".", ",")} € en ${ficha.nombre || bote}.`,
      url: `/bote/${bote}`,
      etiqueta: `pago-${bote}`,
      tipo: "pago",
    }).catch((e) => console.error("Push:", e.message));
    return respuesta(res, 200, {
      ok: true,
      mensaje: `Apuntado: ${persona}, ${importe.toFixed(2).replace(".", ",")} € en mano en ${ficha.nombre || bote} (lo recibió ${recibido}).`,
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido apuntarlo. Inténtalo en un rato." });
  }
}
