import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, respuesta, hoyIso, resolverPersona } from "../lib/gh.js";

const CABECERA = ["fecha", "persona", "importe", "concepto", "medio", "apuntado_por", "nota"];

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

/**
 * Devoluciones: dinero que sale de la cuenta (o se descuenta de la cuota) para
 * pagarle a quien adelantó un gasto. Vale para gastos de la Peña y para botes.
 * Acepta una persona, una lista en `por_devolver` o un importe `libre`.
 */
export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const quien = (cuerpo.persona || cuerpo.apuntado_por || "").toString().trim();
  if (!quien) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo apunta." });

  const medio = ["transferencia", "descontado"].includes((cuerpo.medio || "").toString().trim().toLowerCase())
    ? (cuerpo.medio || "").toString().trim().toLowerCase()
    : "transferencia";
  const concepto = (cuerpo.concepto || cuerpo.gasto || "devolución").toString().trim().slice(0, 120);
  const nota = (cuerpo.nota || "").toString().trim().slice(0, 200);

  // Una persona, varias, o un importe libre.
  const lista = [];
  if (Array.isArray(cuerpo.por_devolver)) {
    for (const x of cuerpo.por_devolver) {
      const persona = (x && (x.persona || x.a || x.nombre)) || "";
      const importe = numero(x && (x.importe ?? x.cantidad));
      if (persona && importe && importe > 0) lista.push({ persona: persona.toString().trim(), importe, concepto: (x.concepto || concepto).toString() });
    }
  } else if (cuerpo.a || cuerpo.persona_devolver) {
    const importe = numero(cuerpo.importe);
    if (!importe || importe <= 0) return respuesta(res, 400, { ok: false, error: "El importe no es válido." });
    lista.push({ persona: (cuerpo.a || cuerpo.persona_devolver).toString().trim(), importe, concepto });
  } else if (cuerpo.libre !== undefined) {
    const importe = numero(cuerpo.libre);
    if (!importe || importe <= 0) return respuesta(res, 400, { ok: false, error: "El importe libre no es válido." });
    lista.push({ persona: "libre", importe, concepto: concepto || "devolución libre" });
  }

  if (!lista.length) return respuesta(res, 400, { ok: false, error: "Dime a quién y cuánto se le devuelve." });

  try {
    const configF = await leerFichero("config.json");
    const canonicos = configF ? JSON.parse(configF.texto).miembros || [] : [];
    const f = await leerFichero("datos/devoluciones.csv");
    const filas = f ? analizarCsv(f.texto) : [];
    const cuerpoFilas = filas.length > 1 ? filas.slice(1) : [];
    const nuevas = lista.map((d) => [
      hoyIso(),
      d.persona === "libre" ? "libre" : resolverPersona(canonicos, d.persona) || d.persona,
      d.importe.toFixed(2),
      d.concepto,
      medio,
      resolverPersona(canonicos, quien) || quien,
      nota,
    ]);
    await escribirFichero(
      "datos/devoluciones.csv",
      escribirCsv(CABECERA, [...cuerpoFilas, ...nuevas]),
      `Devolución: ${lista.map((d) => `${d.persona} ${d.importe.toFixed(2)}`).join(", ")} (${quien})`,
      f ? f.sha : undefined
    );
    return respuesta(res, 200, {
      ok: true,
      cuantas: nuevas.length,
      mensaje:
        nuevas.length === 1
          ? `Apuntado: ${lista[0].importe.toFixed(2).replace(".", ",")} € a ${lista[0].persona}.`
          : `Apuntadas ${nuevas.length} devoluciones.`,
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido apuntar la devolución. Inténtalo en un rato." });
  }
}
