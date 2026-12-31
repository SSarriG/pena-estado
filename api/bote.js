import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, respuesta, hoyIso, resolverPersona } from "../lib/gh.js";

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

/** Elimina un bote sin borrar ficheros: el motor deja de publicar los descartados y el nombre queda libre. */
async function descartar(res, cuerpo) {
  const id = (cuerpo.bote || "").toString().trim();
  const entrada = (cuerpo.persona || "").toString().trim();
  if (!/^[a-z0-9-]{1,60}$/.test(id)) return respuesta(res, 400, { ok: false, error: "Dime qué bote quieres eliminar." });
  if (!entrada) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo elimina." });

  const [configF, fichaF, pagosF, marcasF] = await Promise.all(
    ["config.json", `botes/${id}.json`, `botes/${id}.csv`, "datos/marcas.csv"].map((r) => leerFichero(r))
  );
  if (!fichaF) return respuesta(res, 404, { ok: false, error: "Ese bote no existe." });
  const ficha = JSON.parse(fichaF.texto);
  const estado = (ficha.estado || (ficha.cerrado ? "cerrado" : "abierto")).toLowerCase();
  if (estado === "descartado") return respuesta(res, 404, { ok: false, error: "Ese bote ya estaba eliminado." });
  if (estado === "cerrado" || ficha.cerrado) return respuesta(res, 409, { ok: false, error: "Ese bote está cerrado y se queda como está." });
  // Con dinero dentro no se elimina: esos ingresos se quedarían sin bote y las cuentas no cuadrarían.
  if (pagosF && analizarCsv(pagosF.texto).length > 1) {
    return respuesta(res, 409, { ok: false, error: "En ese bote ya hay dinero apuntado. Solo lo puede eliminar el tesorero." });
  }

  const quien = resolverPersona(configF ? JSON.parse(configF.texto).miembros || [] : [], entrada) || entrada;
  const nombre = ficha.nombre || id;

  // Los avisos de pago se retiran antes, para que otro bote con el mismo nombre no los herede.
  const marcas = marcasF ? analizarCsv(marcasF.texto) : [];
  const iA = (marcas[0] || []).indexOf("ambito");
  const iE = (marcas[0] || []).indexOf("estado");
  let retirados = 0;
  if (iA >= 0 && iE >= 0) {
    for (const f of marcas.slice(1)) {
      if (normalizar(f[iA]) === id && normalizar(f[iE]) === "sin_confirmar") {
        f[iE] = "descartado";
        retirados++;
      }
    }
  }
  if (retirados) await escribirFichero("datos/marcas.csv", escribirCsv(marcas[0], marcas.slice(1)), `Avisos retirados del bote ${nombre}`, marcasF.sha);

  ficha.estado = "descartado";
  ficha.historial = [...(ficha.historial || []), { fecha: hoyIso(), quien, que: "descartado" }];
  await escribirFichero(`botes/${id}.json`, JSON.stringify(ficha, null, 2) + "\n", `Bote eliminado: ${nombre} (${quien})`, fichaF.sha);
  return respuesta(res, 200, { ok: true, mensaje: `Eliminado: ${nombre}. En un minuto deja de salir en la página.` });
}

export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  if (cuerpo.accion === "descartar") {
    try {
      return await descartar(res, cuerpo);
    } catch (e) {
      console.error(e);
      return respuesta(res, 500, { ok: false, error: "No he podido eliminar el bote. Inténtalo en un rato." });
    }
  }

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
      estado: "abierto",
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
      mensaje: "Bote creado y ya publicado en la página. Añade quién entra y los gastos cuando los sepas.",
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido crear el bote. Inténtalo en un rato." });
  }
}
