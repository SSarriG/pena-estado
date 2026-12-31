import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, respuesta, hoyIso } from "../lib/gh.js";

const CABECERA_MARCAS = ["fecha", "persona", "ambito", "periodo", "nota", "estado"];
const CABECERA_CUOTAS = ["mes", "persona", "importe", "fecha_pago", "medio", "nota"];

async function leerCuerpo(req) {
  const trozos = [];
  for await (const t of req) trozos.push(t);
  try {
    return JSON.parse(Buffer.concat(trozos).toString("utf8") || "{}");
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
  return porNombre.length === 1 ? porNombre[0] : null;
}

function mesActual() {
  const partes = new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const año = partes.find((p) => p.type === "year").value;
  const mes = partes.find((p) => p.type === "month").value;
  return `${año}-${mes}`;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const nombre = (cuerpo.persona || cuerpo.nombre || "").toString().trim();
  const ambito = ((cuerpo.ambito || "cuota").toString().trim() || "cuota");
  const nota = (cuerpo.nota || "").toString().trim().slice(0, 200);
  let periodo = (cuerpo.periodo || "").toString().trim();

  if (!nombre) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién avisa." });

  try {
    const configF = await leerFichero("config.json");
    const config = configF ? JSON.parse(configF.texto) : {};
    const miembros = (config.miembros || []).map((m) => m.toString().trim()).filter(Boolean);

    let persona;
    let fichaBote = null;

    if (normalizar(ambito) === "cuota") {
      persona = buscarMiembro(miembros, nombre);
      if (!persona) {
        return respuesta(res, 400, { ok: false, error: `No encuentro a «${nombre}» entre los miembros. Escríbelo como aparece en la lista.` });
      }
      if (!periodo) periodo = mesActual();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) {
        return respuesta(res, 400, { ok: false, error: "El mes no es válido." });
      }
    } else {
      const ficha = await leerFichero(`botes/${ambito}.json`);
      if (!ficha) return respuesta(res, 404, { ok: false, error: "Ese bote no existe." });
      fichaBote = JSON.parse(ficha.texto);
      const delBote = (fichaBote.miembros || []).map((m) => m.toString().trim()).filter(Boolean);
      persona = buscarMiembro(delBote, nombre);
      if (!persona) {
        return respuesta(res, 400, { ok: false, error: `No encuentro a «${nombre}» en la lista de ese bote.` });
      }
      periodo = "";
    }

    // Ya consta como pagado en el libro: no hace falta aviso.
    const rutaPagos = normalizar(ambito) === "cuota" ? "datos/cuotas.csv" : `botes/${ambito}.csv`;
    const pagosF = await leerFichero(rutaPagos);
    if (pagosF) {
      const filas = analizarCsv(pagosF.texto);
      const cabecera = filas[0] || [];
      const iP = cabecera.findIndex((c) => normalizar(c) === "persona");
      const iMes = cabecera.findIndex((c) => normalizar(c) === "mes");
      const yaEsta = filas.slice(1).some((f) => {
        if (normalizar(f[iP] || "") !== normalizar(persona)) return false;
        if (normalizar(ambito) === "cuota") return (f[iMes] || "").trim() === periodo;
        return true;
      });
      if (yaEsta) {
        return respuesta(res, 409, { ok: false, error: "Ya constas como pagado. No hace falta avisar." });
      }
    }

    const marcasF = await leerFichero("datos/marcas.csv");
    const filas = marcasF ? analizarCsv(marcasF.texto) : [];
    const cabecera = filas[0] && filas[0].length >= 6 ? filas[0] : CABECERA_MARCAS;
    const cuerpoFilas = filas[0] && filas[0].length >= 6 ? filas.slice(1) : [];
    const col = (fila, clave) => fila[cabecera.findIndex((c) => normalizar(c) === clave)] || "";

    const yaAvisado = cuerpoFilas.some(
      (f) =>
        normalizar(col(f, "persona")) === normalizar(persona) &&
        normalizar(col(f, "ambito")) === normalizar(ambito) &&
        (col(f, "periodo") || "").trim() === periodo &&
        normalizar(col(f, "estado")) === "sin_confirmar"
    );
    if (yaAvisado) {
      return respuesta(res, 409, { ok: false, error: "Ya has avisado de que has pagado. En cuanto llegue el ingreso se confirma solo." });
    }

    cuerpoFilas.push([hoyIso(), persona, ambito, periodo, nota, "sin_confirmar"]);
    await escribirFichero(
      "datos/marcas.csv",
      escribirCsv(CABECERA_MARCAS, cuerpoFilas),
      `Aviso de pago: ${persona} (${ambito}${periodo ? " " + periodo : ""})`,
      marcasF ? marcasF.sha : undefined
    );

    return respuesta(res, 200, {
      ok: true,
      estado: "avisado",
      mensaje: "Aviso apuntado. No cuenta como pagado hasta que el ingreso llegue al banco; en la página sales como avisado.",
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido apuntar el aviso. Inténtalo en un rato." });
  }
}
