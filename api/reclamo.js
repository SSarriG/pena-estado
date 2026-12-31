import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, hoyIso, respuesta, nombrePublico, resolverPersona } from "../lib/gh.js";

const COLUMNAS_RECLAMOS = ["codigo", "fecha_reclamo", "persona", "destino", "estado", "motivo"];

const RUTA_IGNORADOS = "datos/ignorados.csv";

/** Ignorar no toca el libro: el ingreso sigue contando en el saldo y solo cambia de sitio en la página. */
async function ignorar(res, accion, codigo, entrada) {
  if (!codigo) return respuesta(res, 400, { ok: false, error: "Falta el ingreso." });
  if (!entrada) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo cambia." });
  const [configF, sinF, reclamosF, ignoradosF] = await Promise.all(["config.json", "datos/sin_identificar.csv", "datos/reclamos.csv", RUTA_IGNORADOS].map(leerFichero));
  const quien = resolverPersona(configF ? JSON.parse(configF.texto).miembros || [] : [], entrada) || entrada;
  const filas = ignoradosF ? analizarCsv(ignoradosF.texto).slice(1) : [];
  const esta = filas.some((f) => f[0] === codigo);
  if (accion === "ignorar") {
    if (esta) return respuesta(res, 409, { ok: false, error: "Ya estaba ignorado." });
    if (!sinF || !analizarCsv(sinF.texto).slice(1).some((f) => (f[0] || "").trim() === codigo)) return respuesta(res, 404, { ok: false, error: "Ese ingreso ya no está en la lista. Recarga la página." });
    if (reclamosF && analizarCsv(reclamosF.texto).slice(1).some((f) => (f[0] || "").trim() === codigo && (f[4] || "").trim().toLowerCase() !== "rechazado")) {
      return respuesta(res, 409, { ok: false, error: "Alguien acaba de decir que es suyo. Mientras se revisa no se puede ignorar." });
    }
    filas.push([codigo, hoyIso(), quien]);
  } else if (!esta) return respuesta(res, 409, { ok: false, error: "Ese ingreso ya no estaba ignorado." });
  const quedan = accion === "ignorar" ? filas : filas.filter((f) => f[0] !== codigo);
  await escribirFichero(RUTA_IGNORADOS, escribirCsv(["codigo", "fecha", "persona"], quedan), `${accion === "ignorar" ? "Ignorado" : "Recuperado"} el ingreso ${codigo} (${quien})`, ignoradosF ? ignoradosF.sha : undefined);
  return respuesta(res, 200, { ok: true, mensaje: accion === "ignorar" ? "Ignorado. Está abajo, en Ignorados." : "Recuperado." });
}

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

  const accion = normalizar(cuerpo.accion);
  if (accion === "ignorar" || accion === "recuperar") {
    try {
      return await ignorar(res, accion, codigo, nombre);
    } catch (e) {
      console.error(e);
      return respuesta(res, 500, { ok: false, error: "No he podido guardarlo. Inténtalo en un rato." });
    }
  }
  const paraQue = (cuerpo.para_que || "").toString().trim().slice(0, 200);
  const esOtro = normalizar(destino) === "otro";
  if (esOtro && !paraQue) return respuesta(res, 400, { ok: false, error: "Escribe para qué es." });

  if (!codigo) return respuesta(res, 400, { ok: false, error: "Falta el ingreso que quieres reclamar." });
  if (!nombre) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién paga." });

  try {
    const configF = await leerFichero("config.json");
    if (!configF) return respuesta(res, 500, { ok: false, error: "No encuentro la configuración de la Peña." });
    const config = JSON.parse(configF.texto);

    const esCuota = normalizar(destino) === "cuota";
    let miembros = (config.miembros || []).map((m) => m.toString().trim()).filter(Boolean);
    let nombreDestino = "la cuota del mes";

    if (esOtro) nombreDestino = paraQue;
    else if (!esCuota) {
      const fichaF = await leerFichero(`botes/${destino}.json`);
      if (!fichaF) return respuesta(res, 400, { ok: false, error: "Ese bote no existe." });
      const ficha = JSON.parse(fichaF.texto);
      miembros = (ficha.miembros || []).map((m) => m.toString().trim()).filter(Boolean);
      nombreDestino = ficha.nombre || destino;
    }

    const [sinIdF, reclamosF, pagosF] = await Promise.all([
      leerFichero("datos/sin_identificar.csv"),
      leerFichero("datos/reclamos.csv"),
      esOtro ? null : leerFichero(esCuota ? "datos/cuotas.csv" : `botes/${destino}.csv`),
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

    const yaApuntado = !esOtro && filasReclamos.find(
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

    // Cuánto ha entrado y cuánto le toca: la diferencia se apunta para que se vea en el historial.
    // Margen de 1 € para redondeos; fuera de ahí, la guardia pide confirmación.
    let nota = "";
    try {
      const estadoF = await leerFichero("estado.json");
      if (estadoF) {
        const est = JSON.parse(estadoF.texto);
        const fila = filasSin.find((f) => (f[0] || "").trim() === codigo) || [];
        const importeIngreso = Number(String(fila[3] ?? "").replace(",", ".")) || 0;
        let leToca = null;
        if (esCuota) {
          const m = (est.miembros || []).find((x) => normalizar(x.nombre) === normalizar(miembro));
          if (m) leToca = Number(m.debe) || 0;
        } else {
          const b = (est.botes || []).find((x) => x.id === destino);
          const d = b && (b.miembros_detalle || []).find((x) => normalizar(x.nombre) === normalizar(miembro));
          if (d) leToca = Number(d.debe) || 0;
        }
        if (leToca !== null && Math.abs(importeIngreso - leToca) > 0.005) {
          const dif = Math.round((importeIngreso - leToca) * 100) / 100;
          nota = Math.abs(dif) <= 1
            ? `encaja con margen: pagó ${importeIngreso.toFixed(2)} y le tocan ${leToca.toFixed(2)}, ${Math.abs(dif).toFixed(2)} a favor ${dif > 0 ? "del bote" : "suyo"}`
            : `no cuadra: pagó ${importeIngreso.toFixed(2)} y le tocan ${leToca.toFixed(2)}, ${Math.abs(dif).toFixed(2)} de ${dif > 0 ? "más" : "menos"}`;
        }
      }
    } catch (e) {
      console.error("No he podido comparar el importe del reclamo:", e.message);
    }

    const nuevas = [...filasReclamos, [codigo, hoyIso(), miembro, destino, "recibido",
      [esOtro ? `dice que es para: ${paraQue}` : "", nota].filter(Boolean).join(". ")]];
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
