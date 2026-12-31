import { leerFichero, escribirFichero, escribirBinario, analizarCsv, escribirCsv, normalizar, respuesta } from "../lib/gh.js";

const LIMITE_BYTES = 3.5 * 1024 * 1024;
const TIPOS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

async function leerCuerpo(req) {
  const trozos = [];
  for await (const t of req) trozos.push(t);
  return Buffer.concat(trozos).toString("utf8");
}

function slug(s) {
  return normalizar(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "sin-nombre";
}

export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  let cuerpo;
  try {
    cuerpo = JSON.parse((await leerCuerpo(req)) || "{}");
  } catch {
    return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });
  }

  const bote = (cuerpo.bote || "").toString().trim();
  const nombre = (cuerpo.nombre || "").toString().trim();
  const tipo = (cuerpo.tipo || "").toString().trim();
  const datos = (cuerpo.imagen || "").toString();

  if (!bote) return respuesta(res, 400, { ok: false, error: "Dime de qué bote es la foto." });
  if (!nombre) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién la sube." });
  if (!datos.startsWith("data:")) return respuesta(res, 400, { ok: false, error: "La foto no ha llegado bien. Prueba otra vez." });

  // El tipo puede venir en `tipo` (MIME) o dentro del propio data URL; manda el que sea valido.
  const mimeDatos = (datos.match(/^data:([^;,]+)[;,]/) || [])[1] || "";
  const mime = TIPOS[tipo] ? tipo : TIPOS[mimeDatos] ? mimeDatos : "";
  if (!mime) return respuesta(res, 415, { ok: false, error: "Solo vale foto en JPG, PNG o WEBP." });

  const base64 = datos.slice(datos.indexOf(",") + 1);
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length > LIMITE_BYTES) {
    return respuesta(res, 413, { ok: false, error: "La foto pesa demasiado (máximo 3,5 MB). Hazla con menos resolución." });
  }
  if (buffer.length < 256) return respuesta(res, 400, { ok: false, error: "Esa foto parece vacía. Prueba otra vez." });

  try {
    const sello = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const fichero = `recibos/pendientes/${sello}-${slug(bote)}-${slug(nombre)}.${TIPOS[mime]}`;

    await escribirBinario(fichero, buffer, `Foto de ticket pendiente: ${bote} (${nombre})`);

    const registro = await leerFichero("recibos/pendientes/registro.csv");
    const filas = registro ? analizarCsv(registro.texto).slice(1) : [];
    filas.push([new Date().toISOString(), bote, nombre, fichero, "pendiente", ""]);
    await escribirFichero(
      "recibos/pendientes/registro.csv",
      escribirCsv(["fecha", "bote", "persona", "fichero", "estado", "nota"], filas),
      `Registro: foto de ${nombre} para ${bote}`,
      registro ? registro.sha : undefined
    );

    return respuesta(res, 200, {
      ok: true,
      mensaje: "Foto recibida. No sale en la web hasta que la mire; si vale, la cuelgo yo en el bote.",
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido guardar la foto. Inténtalo en un rato." });
  }
}
