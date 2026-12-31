import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, hoyIso, respuesta } from "../lib/gh.js";

const COLUMNAS_RECLAMOS = ["codigo", "fecha_reclamo", "persona", "destino", "estado", "motivo"];

async function leerCuerpo(req) {
  const trozos = [];
  for await (const t of req) trozos.push(t);
  const texto = Buffer.concat(trozos).toString("utf8");
  try {
    return JSON.parse(texto || "{}");
  } catch {
    return null;
  }
}

function buscarMiembro(miembros, nombre) {
  const n = normalizar(nombre);
  if (!n) return null;
  const exacto = miembros.find((m) => normalizar(m) === n);
  if (exacto) return exacto;
  const porNombre = miembros.filter((m) => normalizar(m).split(" ")[0] === n);
  if (porNombre.length === 1) return porNombre[0];
  return null;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const codigo = (cuerpo.codigo || "").toString().trim();
  const nombre = (cuerpo.nombre || "").toString().trim();
  const destino = (cuerpo.destino || "cuota").toString().trim();

  if (!codigo) return respuesta(res, 400, { ok: false, error: "Falta el ingreso que quieres reclamar." });
  if (!nombre) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién paga." });

  try {
    const [configF, sinIdF, reclamosF] = await Promise.all([
      leerFichero("config.json"),
      leerFichero("datos/sin_identificar.csv"),
      leerFichero("datos/reclamos.csv"),
    ]);
    if (!configF) return respuesta(res, 500, { ok: false, error: "No encuentro la configuración de la Peña." });

    const config = JSON.parse(configF.texto);
    const miembros = config.miembros || [];
    const destinos = Object.values(config.formulario_reclamo?.destinos || { "Cuota del mes": "cuota" });
    if (!destinos.includes(destino)) return respuesta(res, 400, { ok: false, error: "Ese destino no existe." });

    const filasSinId = analizarCsv(sinIdF ? sinIdF.texto : "").slice(1);
    const movimiento = filasSinId.find((f) => (f[0] || "").trim() === codigo);
    if (!movimiento) {
      return respuesta(res, 404, {
        ok: false,
        error: "Ese ingreso ya no está en la lista: o lo ha reclamado alguien, o no existe. Recarga la página.",
      });
    }

    const miembro = buscarMiembro(miembros, nombre);
    if (!miembro) {
      return respuesta(res, 400, {
        ok: false,
        error: "No encuentro ese nombre en la lista de la Peña. Escríbelo como aparece en el grupo (nombre y apellido si lo tienes).",
      });
    }

    const filasReclamos = analizarCsv(reclamosF ? reclamosF.texto : "").slice(1);
    const yaReclamado = filasReclamos.find(
      (f) => (f[0] || "").trim() === codigo && (f[4] || "").trim().toLowerCase() !== "rechazado"
    );
    if (yaReclamado) {
      return respuesta(res, 409, {
        ok: false,
        error: `Ese ingreso ya lo ha reclamado ${yaReclamado[2] || "otra persona"}. Si crees que es un error, dilo y lo miro.`,
      });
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
        error: `${miembro} ya tiene la cuota de este mes apuntada. Si no es así, dímelo y lo reviso.`,
      });
    }

    const nuevas = [...filasReclamos, [codigo, hoyIso(), miembro, destino, "recibido", ""]];
    await escribirFichero(
      "datos/reclamos.csv",
      escribirCsv(COLUMNAS_RECLAMOS, nuevas),
      `Reclamo de ${miembro} sobre ${codigo}`,
      reclamosF ? reclamosF.sha : undefined
    );

    return respuesta(res, 200, {
      ok: true,
      mensaje: `Apuntado, ${miembro}. Queda pendiente de que lo mire y lo confirme; el ingreso no se toca hasta entonces.`,
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido apuntar el reclamo. Inténtalo en un rato." });
  }
}
