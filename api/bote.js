import { leerFichero, escribirFichero, normalizar, respuesta, hoyIso, resolverPersona } from "../lib/gh.js";

async function leerCuerpo(req) {
  const trozos = [];
  for await (const t of req) trozos.push(t);
  try {
    return JSON.parse(Buffer.concat(trozos).toString("utf8") || "{}");
  } catch {
    return null;
  }
}

function slug(texto) {
  return normalizar(texto).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const nombre = (cuerpo.nombre || "").toString().trim();
  const quien = (cuerpo.persona || "").toString().trim();
  const fecha = (cuerpo.fecha || "").toString().trim();
  const nota = (cuerpo.nota || "").toString().trim().slice(0, 200);
  const configF = await leerFichero("config.json");
  const canonicos = configF ? JSON.parse(configF.texto).miembros || [] : [];
  const miembros = [...new Set(
    (Array.isArray(cuerpo.miembros) ? cuerpo.miembros : [])
      .map((m) => m.toString().trim())
      .filter(Boolean)
      .map((m) => resolverPersona(canonicos, m) || m)
  )];
  const coste = cuerpo.coste_total === "" || cuerpo.coste_total === undefined || cuerpo.coste_total === null
    ? null
    : Number(String(cuerpo.coste_total).replace(",", "."));

  if (!nombre) return respuesta(res, 400, { ok: false, error: "Ponle un nombre al bote." });
  if (!quien) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo crea." });
  if (miembros.length < 2) return respuesta(res, 400, { ok: false, error: "Apunta al menos a dos personas: sin lista no se puede saber quién falta." });
  if (coste !== null && (!Number.isFinite(coste) || coste <= 0)) {
    return respuesta(res, 400, { ok: false, error: "El coste total no es un número válido." });
  }
  if (fecha && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return respuesta(res, 400, { ok: false, error: "La fecha no es válida (AAAA-MM-DD)." });
  }

  const id = slug(nombre);
  if (!id) return respuesta(res, 400, { ok: false, error: "Ese nombre no vale; usa letras o números." });

  try {
    const yaHay = await leerFichero(`botes/${id}.json`);
    if (yaHay) return respuesta(res, 409, { ok: false, error: `Ya existe un bote con ese nombre (${id}). Ponle otro.` });

    const ficha = {
      nombre,
      coste_total: coste,
      objetivo: null,
      aportacion: null,
      fecha: fecha || null,
      miembros,
      recibo: null,
      cerrado: false,
      borrador: true,
      creado: hoyIso(),
      creado_por: quien,
      nota,
    };
    await escribirFichero(`botes/${id}.json`, JSON.stringify(ficha, null, 2) + "\n", `Bote en borrador: ${nombre} (${quien})`);
    await escribirFichero(`botes/${id}.csv`, "fecha,persona,importe,nota\n", `Pagos del bote ${nombre}`);

    return respuesta(res, 200, {
      ok: true,
      id,
      mensaje: "Bote creado en borrador. Sale en la página cuando Sergio lo revise y lo publique; hasta entonces no lo ve nadie.",
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido crear el bote. Inténtalo en un rato." });
  }
}
