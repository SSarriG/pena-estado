import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, hoyIso, respuesta, nombrePublico, resolverPersona } from "../lib/gh.js";

const COLUMNAS_RECLAMOS = ["codigo", "fecha_reclamo", "persona", "destino", "estado", "motivo"];

async function leerCuerpo(req) {
  const trozos = [];
  for await (const t of req) trozos.push(t);
  try {
    return JSON.parse(Buffer.concat(trozos).toString("utf8") || "{}");
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const codigo = (cuerpo.codigo || "").toString().trim();
  const nombre = (cuerpo.nombre || cuerpo.persona || "").toString().trim();
  const destino = ((cuerpo.destino || "cuota").toString().trim() || "cuota");

  if (!codigo) return respuesta(res, 400, { ok: false, error: "Falta el ingreso que quieres reclamar." });
  if (!nombre) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién paga." });

  try {
    const configF = await leerFichero("config.json");
    if (!configF) return respuesta(res, 500, { ok: false, error: "No encuentro la configuración de la Peña." });
    const config = JSON.parse(configF.texto);

    const esCuota = normalizar(destino) === "cuota";
    let miembros = (config.miembros || []).map((m) => m.toString().trim()).filter(Boolean);
    let nombreDestino = "la cuota del mes";

    if (!esCuota) {
      const fichaF = await leerFichero(`botes/${destino}.json`);
      if (!fichaF) return respuesta(res, 400, { ok: false, error: "Ese bote no existe." });
      const ficha = JSON.parse(fichaF.texto);
      miembros = (ficha.miembros || []).map((m) => m.toString().trim()).filter(Boolean);
      nombreDestino = ficha.nombre || destino;
    }

    const [sinIdF, reclamosF, pagosF] = await Promise.all([
      leerFichero("datos/sin_identificar.csv"),
      leerFichero("datos/reclamos.csv"),
      leerFichero(esCuota ? "datos/cuotas.csv" : `botes/${destino}.csv`),
    ]);

    const filasSin = sinIdF ? analizarCsv(sinIdF.texto).slice(1) : [];
    if (!filasSin.some((f) => (f[0] || "").trim() === codigo)) {
      return respuesta(res, 404, {
        ok: false,
        error: "Ese ingreso ya no está en la lista: o lo ha reclamado alguien, o no existe. Recarga la página.",
      });
    }

    const filasReclamos = reclamosF ? analizarCsv(reclamosF.texto).slice(1) : [];
    const yaReclamado = filasReclamos.find(
      (f) => (f[0] || "").trim() === codigo && (f[4] || "").trim().toLowerCase() !== "rechazado"
    );
    if (yaReclamado) {
      const quien = nombrePublico(yaReclamado[2]);
      return respuesta(res, 409, {
        ok: false,
        error: quien
          ? `Ese ingreso ya lo ha reclamado ${quien}. Si crees que es un error, dilo y lo miro.`
          : "Ese ingreso ya lo ha reclamado otra persona. Si crees que es un error, dilo y lo miro.",
      });
    }

    const miembro = resolverPersona(miembros, nombre);
    if (!miembro) {
      return respuesta(res, 400, {
        ok: false,
        error: "No encuentro ese nombre en la lista. Escríbelo como aparece en el grupo.",
      });
    }

    if (pagosF) {
      const filas = analizarCsv(pagosF.texto);
      const cabecera = filas[0] || [];
      const iP = cabecera.findIndex((c) => normalizar(c) === "persona");
      const yaEsta = filas.slice(1).some((f) => iP >= 0 && normalizar(f[iP] || "") === normalizar(miembro));
      if (yaEsta) {
        return respuesta(res, 409, {
          ok: false,
          error: `${nombrePublico(miembro)} ya consta como pagado en ${nombreDestino}. Si no es así, dímelo y lo reviso.`,
        });
      }
    }

    const yaApuntado = filasReclamos.find(
      (f) =>
        normalizar(f[2]) === normalizar(miembro) &&
        (f[3] || "").trim() === destino &&
        (f[4] || "").trim().toLowerCase() !== "rechazado"
    );
    if (yaApuntado) {
      return respuesta(res, 409, {
        ok: false,
        error: `${nombrePublico(miembro)} ya tiene un pago reclamado en ${nombreDestino}. Si no es así, dímelo y lo reviso.`,
      });
    }

    const nuevas = [...filasReclamos, [codigo, hoyIso(), miembro, destino, "recibido", ""]];
    await escribirFichero(
      "datos/reclamos.csv",
      escribirCsv(COLUMNAS_RECLAMOS, nuevas),
      `Reclamo de ${miembro} sobre ${codigo} (${destino})`,
      reclamosF ? reclamosF.sha : undefined
    );

    return respuesta(res, 200, {
      ok: true,
      mensaje: `Apuntado, ${nombrePublico(miembro)}. Queda pendiente de que lo mire y lo confirme; el ingreso no se toca hasta entonces.`,
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido apuntar el reclamo. Inténtalo en un rato." });
  }
}
