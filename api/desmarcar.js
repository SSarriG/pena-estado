import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, respuesta, resolverPersona, cargarAlias } from "../lib/gh.js";

const CABECERA_MARCAS = ["fecha", "persona", "ambito", "periodo", "nota", "estado"];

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
  await cargarAlias();
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const nombre = (cuerpo.persona || cuerpo.nombre || "").toString().trim();
  const ambito = ((cuerpo.ambito || "cuota").toString().trim() || "cuota");
  const periodo = (cuerpo.periodo || "").toString().trim();
  if (!nombre) return respuesta(res, 400, { ok: false, error: "Dime de quién es el aviso que quieres quitar." });

  try {
    const marcasF = await leerFichero("datos/marcas.csv");
    if (!marcasF) return respuesta(res, 404, { ok: false, error: "No hay ningún aviso apuntado." });

    const filas = analizarCsv(marcasF.texto);
    const cabecera = filas[0] && filas[0].length >= 6 ? filas[0] : CABECERA_MARCAS;
    const cuerpoFilas = filas[0] && filas[0].length >= 6 ? filas.slice(1) : [];
    const i = (clave) => cabecera.findIndex((c) => normalizar(c) === clave);
    const col = (fila, clave) => fila[i(clave)] || "";

    const candidatas = [
      ...new Set(
        cuerpoFilas
          .filter((f) => normalizar(col(f, "estado")) === "sin_confirmar" && normalizar(col(f, "ambito")) === normalizar(ambito))
          .map((f) => (col(f, "persona") || "").trim())
          .filter(Boolean)
      ),
    ];
    const persona = resolverPersona(candidatas, nombre);

    let indice = -1;
    for (let k = cuerpoFilas.length - 1; k >= 0; k--) {
      const f = cuerpoFilas[k];
      if (
        (persona
          ? normalizar(col(f, "persona")) === normalizar(persona)
          : normalizar(col(f, "persona")) === normalizar(nombre) ||
            normalizar(col(f, "persona")).split(" ")[0] === normalizar(nombre)) &&
        normalizar(col(f, "ambito")) === normalizar(ambito) &&
        (periodo ? (col(f, "periodo") || "").trim() === periodo : true) &&
        normalizar(col(f, "estado")) === "sin_confirmar"
      ) {
        indice = k;
        break;
      }
    }
    if (indice === -1) return respuesta(res, 404, { ok: false, error: "No hay ningún aviso pendiente con ese nombre." });

    cuerpoFilas[indice][i("estado")] = "descartado";
    await escribirFichero(
      "datos/marcas.csv",
      escribirCsv(CABECERA_MARCAS, cuerpoFilas),
      `Aviso retirado: ${persona || nombre} (${ambito}${periodo ? " " + periodo : ""})`,
      marcasF.sha
    );
    return respuesta(res, 200, { ok: true, mensaje: "Aviso retirado. La página dejará de contar esa persona en un minuto." });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido retirar el aviso. Inténtalo en un rato." });
  }
}
