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
  const quien = (cuerpo.persona || cuerpo.quien || "").toString().trim();
  const fecha = (cuerpo.fecha || "").toString().trim();
  const nota = (cuerpo.nota || "").toString().trim().slice(0, 200);

  if (!nombre) return respuesta(res, 400, { ok: false, error: "Ponle un nombre al bote." });
  if (!quien) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo crea." });
  if (fecha && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return respuesta(res, 400, { ok: false, error: "La fecha no es válida (AAAA-MM-DD)." });
  }

  const id = slug(nombre);
  if (!id) return respuesta(res, 400, { ok: false, error: "Ese nombre no vale; usa letras o números." });

  try {
    const configF = await leerFichero("config.json");
    const canonicos = configF ? JSON.parse(configF.texto).miembros || [] : [];
    const lista = Array.isArray(cuerpo.miembros) ? cuerpo.miembros : [];
    const miembros = [
      ...new Set(
        lista
          .map((m) => m.toString().trim())
          .filter(Boolean)
          .map((m) => resolverPersona(canonicos, m) || m)
      ),
    ];

    const yaHay = await leerFichero(`botes/${id}.json`);
    if (yaHay) {
      const previo = JSON.parse(yaHay.texto);
      if ((previo.estado || "abierto") !== "descartado") {
        return respuesta(res, 409, { ok: false, error: `Ya existe un bote con ese nombre (${id}). Ponle otro.` });
      }
    }

    // Un bote nace abierto y se ve en la web desde el primer momento. Los gastos y la gente se añaden después.
    const ficha = {
      nombre,
      estado: "borrador",
      fecha: fecha || null,
      miembros,
      gastos: [],
      recibo: null,
      nota,
      creado: hoyIso(),
      creado_por: quien,
      paga: {},
      historial: [{ fecha: hoyIso(), quien, que: "creado" }],
    };
    await escribirFichero(`botes/${id}.json`, JSON.stringify(ficha, null, 2) + "\n", `Bote: ${nombre} (${quien})`, yaHay ? yaHay.sha : undefined);
    if (!yaHay) {
      await escribirFichero(`botes/${id}.csv`, "fecha,persona,importe,medio,recibido_por,nota\n", `Pagos del bote ${nombre}`);
    }

    return respuesta(res, 200, {
      ok: true,
      id,
      mensaje: "Bote creado y guardado en borrador. No sale en la página hasta que Sergio lo revise y lo publique; añade quién entra y los gastos cuando los sepas.",
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido crear el bote. Inténtalo en un rato." });
  }
}
