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
    // Si ya estaba ignorado, no es un error: se queda como está y se dice.
    if (esta) return respuesta(res, 200, { ok: true, mensaje: "Ese ingreso ya estaba ignorado; se queda abajo, en Ignorados." });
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

    // Cuánto le FALTA por pagar en ese bote o en ese mes (no lo que le toca en total).
    // La diferencia se calcula contra eso. Margen de 1 € para redondeos.
    let importeIngreso = 0;
    let leFalta = null;
    let diferencia = null;
    let encaja = null;
    let sugerencia = null;
    try {
      const estadoF = await leerFichero("estado.json");
      if (estadoF) {
        const est = JSON.parse(estadoF.texto);
        const fila = filasSin.find((f) => (f[0] || "").trim() === codigo) || [];
        importeIngreso = Number(String(fila[3] ?? "").replace(",", ".")) || 0;
        if (esCuota) {
          const m = (est.miembros || []).find((x) => normalizar(x.nombre) === normalizar(miembro));
          if (m) leFalta = Number(m.debe) || 0;
        } else {
          const b = (est.botes || []).find((x) => x.id === destino);
          const d = b && (b.miembros_detalle || []).find((x) => normalizar(x.nombre) === normalizar(miembro));
          if (d) leFalta = Math.max(0, Number(d.debe) || 0);
        }
        if (leFalta !== null) {
          diferencia = Math.round((importeIngreso - leFalta) * 100) / 100;
          encaja = Math.abs(diferencia) <= 1;
          // Si el ingreso que ha cogido no encaja, se le ofrece el más cercano que sí.
          if (!encaja) {
            const yaCogidos = new Set(filasReclamos
              .filter((f) => (f[4] || "").trim().toLowerCase() !== "rechazado")
              .map((f) => (f[0] || "").trim()));
            const cercanos = filasSin
              .filter((f) => (f[0] || "").trim() !== codigo && !yaCogidos.has((f[0] || "").trim()))
              .map((f) => ({
                codigo: (f[0] || "").trim(),
                importe: Number(String(f[3] ?? "").replace(",", ".")) || 0,
              }))
              .map((x) => ({ ...x, diferencia: Math.round((x.importe - leFalta) * 100) / 100 }))
              .filter((x) => Math.abs(x.diferencia) <= 1)
              .sort((a, b) => Math.abs(a.diferencia) - Math.abs(b.diferencia));
            if (cercanos.length) sugerencia = cercanos[0];
          }
        }
      }
    } catch (e) {
      console.error("No he podido comparar el importe del reclamo:", e.message);
    }

    // Importes en números con signo; la frase la pone la web.
    const candidato = {
      codigo,
      persona: miembro,
      destino,
      importe: importeIngreso,
      le_falta: leFalta,
      le_toca: leFalta,
      diferencia,
      encaja,
      margen: 1,
      sugerencia,
    };

    // Modo consulta: contesta si encaja y no apunta nada, para poder preguntar antes de confirmar.
    if (cuerpo.consulta === true || cuerpo.solo_consultar === true) {
      return respuesta(res, 200, { ok: true, consulta: true, mensaje: "Sin apuntar nada todavía.", candidato });
    }

    // Ya lo tiene pagado: no se apunta otra vez. Se mira lo que le falta de ESE bote o ESE mes,
    // no si tiene algún pago: quien pagó una parte o la cuota de otro mes sí puede reclamar.
    if (leFalta !== null && leFalta <= 0.005) {
      return respuesta(res, 409, {
        ok: false,
        error: `${nombrePublico(miembro)} ya consta como pagado en ${nombreDestino}. Si no es así, dímelo y lo reviso.`,
        candidato,
      });
    }

    // Se pueden reclamar varios ingresos para el mismo bote o el mismo mes mientras siga debiendo.
    // Lo que no vale es reclamar de más: lo ya reclamado (sin rechazar) más este ingreso no puede pasar de lo que le falta.
    const importeDeCodigo = (c) => {
      const fila = filasSin.find((x) => (x[0] || "").trim() === (c || "").trim());
      return fila ? Number(String(fila[3] ?? "").replace(",", ".")) || 0 : 0;
    };
    const pendienteSuyo = filasReclamos
      .filter((f) => normalizar(f[2]) === normalizar(miembro) && (f[3] || "").trim() === destino
        && (f[4] || "").trim().toLowerCase() === "recibido")
      .reduce((s, f) => s + importeDeCodigo(f[0]), 0);
    if (leFalta !== null && pendienteSuyo + importeIngreso > leFalta + 1) {
      return respuesta(res, 409, {
        ok: false,
        error: `${nombrePublico(miembro)} ya tiene ${pendienteSuyo.toFixed(2)} reclamados en ${nombreDestino} y le faltan ${leFalta.toFixed(2)}.`,
        candidato,
      });
    }
    if (leFalta === null && !esOtro && filasReclamos.some(
      (f) =>
        normalizar(f[2]) === normalizar(miembro) &&
        (f[3] || "").trim() === destino &&
        (f[4] || "").trim().toLowerCase() !== "rechazado"
    )) {
      return respuesta(res, 409, {
        ok: false,
        error: `${nombrePublico(miembro)} ya tiene un pago reclamado en ${nombreDestino}. Si no es así, dímelo y lo reviso.`,
        candidato,
      });
    }

    let nota = "";
    if (leFalta !== null && diferencia !== null && Math.abs(diferencia) > 0.005) {
      nota = encaja
        ? `encaja con margen: pagó ${importeIngreso.toFixed(2)} y le faltan ${leFalta.toFixed(2)}, ${Math.abs(diferencia).toFixed(2)} a favor ${diferencia > 0 ? "del bote" : "suyo"}`
        : `no cuadra: pagó ${importeIngreso.toFixed(2)} y le faltan ${leFalta.toFixed(2)}, ${Math.abs(diferencia).toFixed(2)} de ${diferencia > 0 ? "más" : "menos"}`;
    }
    if (sugerencia) nota = [nota, `quizá sea el ingreso de ${sugerencia.importe.toFixed(2)}`].filter(Boolean).join(". ");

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
      // Para que la web pueda enseñar "¿es este de 21,00? te tocan 20,89, sobran 0,11".
      candidato,
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido apuntar el reclamo. Inténtalo en un rato." });
  }
}
