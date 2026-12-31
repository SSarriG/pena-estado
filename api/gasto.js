import { leerFichero, escribirFichero, analizarCsv, escribirCsv, respuesta, hoyIso, resolverPersona } from "../lib/gh.js";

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

const CABECERA_DEV = ["fecha", "persona", "importe", "concepto", "medio", "apuntado_por", "nota"];

/**
 * Devoluciones: dinero que sale de la cuenta (o se descuenta de la cuota) para
 * pagarle a quien adelantó un gasto. Vale para gastos de la Peña y para botes.
 * Acepta una persona, una lista en `por_devolver` o un importe `libre`.
 */
async function apuntarDevolucion(cuerpo, res) {
  const quien = (cuerpo.persona || cuerpo.apuntado_por || "").toString().trim();
  if (!quien) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo apunta." });

  const medio = ["transferencia", "descontado"].includes((cuerpo.medio || "").toString().trim().toLowerCase())
    ? (cuerpo.medio || "").toString().trim().toLowerCase()
    : "transferencia";
  const concepto = (cuerpo.concepto || cuerpo.gasto || "devolución").toString().trim().slice(0, 120);
  const nota = (cuerpo.nota || "").toString().trim().slice(0, 200);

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
      escribirCsv(CABECERA_DEV, [...cuerpoFilas, ...nuevas]),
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

export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const bote = (cuerpo.bote || "").toString().trim();
  const que = (cuerpo.que || cuerpo.concepto || "").toString().trim().slice(0, 120);
  const importe = numero(cuerpo.importe);
  const quien = (cuerpo.apuntado_por || cuerpo.persona || "").toString().trim();
  const puesto = (cuerpo.puesto_por || "").toString().trim();
  const para = cuerpo.para;
  const nota = (cuerpo.nota || "").toString().trim().slice(0, 200);

  // Un gasto no lleva id: para corregir o quitar se manda como estaba, y si ya no está así no se toca nada.
  const accion = (cuerpo.accion || "crear").toString().trim().toLowerCase();
  const antes = cuerpo.antes && typeof cuerpo.antes === "object" ? cuerpo.antes : null;
  if (accion === "devolver") return await apuntarDevolucion(cuerpo, res);
  if (!["crear", "corregir", "quitar"].includes(accion)) return respuesta(res, 400, { ok: false, error: "No sé hacer eso con un gasto." });
  if (accion !== "crear" && !antes) return respuesta(res, 400, { ok: false, error: "Dime qué gasto es." });
  const HA_CAMBIADO = { ok: false, error: "Ese gasto ha cambiado mientras tanto. Recarga la página y mira cómo está." };

  if (accion !== "quitar" && !que) return respuesta(res, 400, { ok: false, error: "¿Qué es el gasto? Escríbelo en una línea." });
  if (accion !== "quitar" && (importe === null || importe <= 0)) return respuesta(res, 400, { ok: false, error: "El importe no es un número válido." });
  if (!quien) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo apunta." });

  try {
    const configF = await leerFichero("config.json");
    const canonicos = configF ? JSON.parse(configF.texto).miembros || [] : [];

    if (bote) {
      const fichaF = await leerFichero(`botes/${bote}.json`);
      if (!fichaF) return respuesta(res, 404, { ok: false, error: "Ese bote no existe." });
      const ficha = JSON.parse(fichaF.texto);
      if ((ficha.estado || "abierto") === "cerrado") return respuesta(res, 409, { ok: false, error: "Ese bote está cerrado." });

      const miembros = (ficha.miembros || []).map((m) => m.toString().trim());
      const participantes =
        para === undefined || para === null || para === "todos"
          ? "todos"
          : [...new Set((Array.isArray(para) ? para : [para]).map((x) => resolverPersona(miembros, x) || x.toString().trim()).filter(Boolean))];

      const gasto = {
        que,
        importe,
        para: participantes,
        puesto_por: puesto ? resolverPersona(canonicos.concat(miembros), puesto) || puesto : "cuenta",
        apuntado_por: resolverPersona(canonicos, quien) || quien,
        fecha: (cuerpo.fecha || hoyIso()).toString(),
        nota,
      };
      if (accion === "crear") {
        ficha.gastos = [...(ficha.gastos || []), gasto];
      } else {
        const viejo = (ficha.gastos || [])[Number(antes.orden)];
        if (!viejo || viejo.que !== antes.que || Math.abs(Number(viejo.importe) - Number(antes.importe)) > 0.005) return respuesta(res, 409, HA_CAMBIADO);
        if (accion === "quitar") ficha.gastos.splice(Number(antes.orden), 1);
        else ficha.gastos[Number(antes.orden)] = { ...viejo, que, importe, para: participantes, puesto_por: gasto.puesto_por };
      }
      ficha.historial = [...(ficha.historial || []), { fecha: hoyIso(), quien: gasto.apuntado_por, que: accion === "crear" ? "gasto" : `gasto ${accion === "quitar" ? "quitado" : "corregido"}`, detalle: antes ? `${antes.que}, ${Number(antes.importe).toFixed(2)}` : que }];
      await escribirFichero(`botes/${bote}.json`, JSON.stringify(ficha, null, 2) + "\n", `Gasto en ${ficha.nombre || bote}: ${accion === "crear" ? que : `${accion} ${antes.que}`}`, fichaF.sha);
      if (accion === "quitar") return respuesta(res, 200, { ok: true, mensaje: `Quitado: ${antes.que}.` });
      return respuesta(res, 200, { ok: true, mensaje: `Apuntado: ${que} (${importe.toFixed(2).replace(".", ",")} €).` });
    }

    // Gasto de la Peña, fuera de los botes.
    const gastosF = await leerFichero("datos/gastos.csv");
    if (accion !== "crear") {
      const tabla = gastosF ? analizarCsv(gastosF.texto) : [];
      const col = (c) => (tabla[0] || []).indexOf(c);
      const cual = tabla.findIndex((f, i) => i && f[col("fecha")] === antes.fecha && f[col("concepto")] === antes.que
        && Math.abs(numero(f[col("importe")]) - Number(antes.importe)) < 0.005 && (f[col("pagado_por")] || "") === (antes.puesto_por || ""));
      if (cual < 1) return respuesta(res, 409, HA_CAMBIADO);
      if (accion === "quitar") tabla.splice(cual, 1);
      else {
        tabla[cual][col("concepto")] = que;
        tabla[cual][col("importe")] = importe.toFixed(2);
      }
      await escribirFichero("datos/gastos.csv", escribirCsv(tabla[0], tabla.slice(1)), `Gasto de la Peña, ${accion} ${antes.que} (${quien})`, gastosF.sha);
      return respuesta(res, 200, { ok: true, mensaje: accion === "quitar" ? `Quitado: ${antes.que}.` : `Corregido: ${que}.` });
    }
    const filas = gastosF ? gastosF.texto.trim().split("\n") : ["fecha,concepto,importe,pagado_por,nota"];
    // Se respeta la cabecera que ya existe para no romper el libro.
    const cabecera = filas[0].split(",").map((c) => c.trim());
    const valores = {
      fecha: (cuerpo.fecha || hoyIso()).toString(),
      concepto: que,
      importe: importe.toFixed(2),
      pagado_por: puesto ? resolverPersona(canonicos, puesto) || puesto : "cuenta",
      nota: nota || `apuntado por ${resolverPersona(canonicos, quien) || quien}`,
    };
    const nuevo = cabecera
      .map((c) => (valores[c] === undefined ? "" : valores[c]))
      .map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v))
      .join(",");
    const texto = [...filas, nuevo].join("\n") + "\n";
    await escribirFichero("datos/gastos.csv", texto, `Gasto de la Peña: ${que} (${quien})`, gastosF ? gastosF.sha : undefined);
    return respuesta(res, 200, { ok: true, mensaje: `Apuntado el gasto: ${que}.` });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido apuntar el gasto. Inténtalo en un rato." });
  }
}
