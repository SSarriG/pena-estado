import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, respuesta, hoyIso, resolverPersona, cargarAlias } from "../lib/gh.js";
import { avisarGrupo } from "../lib/telegram.js";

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

/** «La cuenta de la Peña» y sus variantes son la cuenta, no una persona. */
const ETIQUETAS_CUENTA = ["cuenta", "la cuenta", "cuenta de la pena", "la cuenta de la pena", "pena", "la pena", "grupo", "el grupo"];
const esCuenta = (v) => {
  const n = normalizar(v);
  return n.startsWith("cuenta") || ETIQUETAS_CUENTA.includes(n);
};

const CABECERA_DEV = ["fecha", "persona", "importe", "concepto", "medio", "apuntado_por", "nota", "gasto"];
const eur = (n) => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(n);
const html = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** La misma clave que usan estado.py y lib/vivo.js para enganchar una devolución con su gasto. */
const claveGasto = (g) =>
  [g.fecha || "", normalizar(g.que || g.concepto || ""), Number(g.importe ?? 0).toFixed(2), normalizar(g.puesto_por || g.pagado_por || "")].join("|");
const fnv = (txt) => {
  let h = 2166136261;
  for (let i = 0; i < txt.length; i++) {
    h ^= txt.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
};
const idDeGasto = (g) => "g-" + fnv(claveGasto(g));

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
    // El gasto puede venir como `antes` (la fila tal cual) o como su id, el que publica el estado.
    let antes = cuerpo.antes && typeof cuerpo.antes === "object" ? cuerpo.antes : null;
    const idPedido = (cuerpo.gasto || "").toString().trim();
    const gastosF = await leerFichero("datos/gastos.csv");
    const tabla = gastosF ? analizarCsv(gastosF.texto) : [];
    const col = (c) => (tabla[0] || []).indexOf(c);
    const filaDeGasto = (r) => ({
      fecha: (r[col("fecha")] || "").trim(),
      que: (r[col("concepto")] || "").trim(),
      importe: Number(String(r[col("importe")] ?? "").replace(",", ".")) || 0,
      puesto_por: (r[col("pagado_por")] || "").trim(),
    });
    if (!antes && idPedido) {
      // Si me mandan el id de un gasto y no lo encuentro, no apunto nada: mejor eso que una devolución suelta.
      const encontrada = col("fecha") >= 0 ? tabla.slice(1).find((r) => idDeGasto(filaDeGasto(r)) === idPedido) : null;
      if (!encontrada) return respuesta(res, 409, { ok: false, error: "Ese gasto ya no está. Recarga la página y mira cómo está." });
      antes = filaDeGasto(encontrada);
    }
    const clave = antes ? claveGasto(antes) : "";
    if (clave) {
      const iG = (filas[0] || []).indexOf("gasto");
      const previas = iG >= 0 ? cuerpoFilas.filter((r) => (r[iG] || "").trim() === clave) : [];
      if (previas.length) {
        return respuesta(res, 409, { ok: false, error: "Ese gasto ya está marcado como devuelto. No lo apunto dos veces." });
      }
      // El gasto tiene que existir tal y como me lo mandan, y no se puede devolver más de lo que fue.
      const cual = tabla.findIndex((r, i) => i && col("fecha") >= 0 && (r[col("fecha")] || "") === (antes.fecha || "")
        && normalizar(r[col("concepto")] || "") === normalizar(antes.que || antes.concepto || "")
        && Math.abs((Number(String(r[col("importe")] ?? "").replace(",", ".")) || 0) - Number(antes.importe ?? 0)) < 0.005
        && normalizar(r[col("pagado_por")] || "") === normalizar(antes.puesto_por || antes.pagado_por || ""));
      if (cual < 1) return respuesta(res, 409, { ok: false, error: "Ese gasto ya no está como me lo mandas. Recarga la página y mira cómo está." });
      const importeGasto = Number(String(tabla[cual][col("importe")] ?? "").replace(",", ".")) || 0;
      const totalNuevo = lista.reduce((s, d) => s + d.importe, 0);
      if (totalNuevo > importeGasto + 0.005) {
        return respuesta(res, 409, { ok: false, error: `Ese gasto es de ${eur(importeGasto)} y me mandas devolver ${eur(totalNuevo)}.` });
      }
    }
    const nuevas = lista.map((d) => [
      hoyIso(),
      d.persona === "libre" ? "libre" : resolverPersona(canonicos, d.persona) || d.persona,
      d.importe.toFixed(2),
      d.concepto,
      medio,
      resolverPersona(canonicos, quien) || quien,
      nota,
      clave,
    ]);
    await escribirFichero(
      "datos/devoluciones.csv",
      escribirCsv(CABECERA_DEV, [...cuerpoFilas, ...nuevas]),
      `Devolución: ${lista.map((d) => `${d.persona} ${d.importe.toFixed(2)}`).join(", ")} (${quien})`,
      f ? f.sha : undefined
    );
    const total = lista.reduce((s, d) => s + d.importe, 0);
    const aQuien = lista.filter((d) => d.persona !== "libre").map((d) => html(d.persona));
    await avisarGrupo(
      aQuien.length
        ? `Devuelto${lista.length === 1 ? "" : "s"} ${eur(total)} a ${aQuien.join(", ")}${lista[0].concepto ? ` (<b>${html(lista[0].concepto)}</b>)` : ""}.`
        : `Apuntada una devolución de ${eur(total)}${lista[0].concepto ? ` (<b>${html(lista[0].concepto)}</b>)` : ""}.`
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
  await cargarAlias();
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
  if (accion === "devolver" || accion === "devuelto") return await apuntarDevolucion(cuerpo, res);
  if (!["crear", "corregir", "quitar"].includes(accion)) return respuesta(res, 400, { ok: false, error: "No sé hacer eso con un gasto." });
  if (accion !== "crear" && !antes) return respuesta(res, 400, { ok: false, error: "Dime qué gasto es." });
  const HA_CAMBIADO = { ok: false, error: "Ese gasto ha cambiado mientras tanto. Recarga la página y mira cómo está." };

  // Quién lo ha puesto: la cuenta, o alguien de la lista. Nunca un nombre raro ni una persona por defecto.
  let quienPuso = null;
  if (accion !== "quitar") {
    if (!puesto || esCuenta(puesto)) quienPuso = "cuenta";
    else {
      const [configF0, fichaF0] = await Promise.all([leerFichero("config.json"), bote ? leerFichero(`botes/${bote}.json`) : Promise.resolve(null)]);
      const lista0 = (configF0 ? JSON.parse(configF0.texto).miembros || [] : [])
        .concat(fichaF0 ? JSON.parse(fichaF0.texto).miembros || [] : []);
      quienPuso = resolverPersona(lista0, puesto);
      if (!quienPuso) {
        return respuesta(res, 400, { ok: false, error: "No sé quién lo ha puesto: elige un nombre de la lista o «La cuenta de la Peña»." });
      }
    }
  }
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
        puesto_por: quienPuso,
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
      console.log(`gasto en bote ${bote}: puesto_por recibido=${JSON.stringify(puesto)} guardado=${gasto.puesto_por}`);
      if (accion === "quitar") return respuesta(res, 200, { ok: true, mensaje: `Quitado: ${antes.que}.`, puesto_por: gasto.puesto_por });
      return respuesta(res, 200, { ok: true, mensaje: `Apuntado: ${que} (${importe.toFixed(2).replace(".", ",")} €).`, puesto_por: gasto.puesto_por });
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
      pagado_por: quienPuso,
      nota: nota || `apuntado por ${resolverPersona(canonicos, quien) || quien}`,
    };
    const nuevo = cabecera
      .map((c) => (valores[c] === undefined ? "" : valores[c]))
      .map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v))
      .join(",");
    const texto = [...filas, nuevo].join("\n") + "\n";
    await escribirFichero("datos/gastos.csv", texto, `Gasto de la Peña: ${que} (${quien})`, gastosF ? gastosF.sha : undefined);
    console.log(`gasto de la Peña: puesto_por recibido=${JSON.stringify(puesto)} guardado=${valores.pagado_por}`);
    return respuesta(res, 200, { ok: true, mensaje: `Apuntado el gasto: ${que}.`, puesto_por: valores.pagado_por });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido apuntar el gasto. Inténtalo en un rato." });
  }
}
