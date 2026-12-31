import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, hoyIso, respuesta, nombrePublico, resolverPersona, cargarAlias } from "../lib/gh.js";
import { avisar } from "../lib/push.js";

const COLUMNAS_RECLAMOS = ["codigo", "fecha_reclamo", "persona", "destino", "estado", "motivo"];

const RUTA_EXTRACTOS = "datos/extractos.csv";

/** Ignorar no toca el libro: el ingreso sigue contando en el saldo y solo cambia de sitio en la página. */
async function ignorar(res, accion, codigo, entrada) {
  if (!codigo) return respuesta(res, 400, { ok: false, error: "Falta el ingreso." });
  if (!entrada) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo cambia." });
  const [configF, extF, reclamosF] = await Promise.all(["config.json", RUTA_EXTRACTOS, "datos/reclamos.csv"].map(leerFichero));
  const quien = resolverPersona(configF ? JSON.parse(configF.texto).miembros || [] : [], entrada) || entrada;
  const filas = extF ? analizarCsv(extF.texto) : [];
  if (filas.length < 2) return respuesta(res, 404, { ok: false, error: "Ese ingreso ya no está en la lista. Recarga la página." });
  const cab = filas[0];
  const iId = cab.indexOf("id");
  const iCat = cab.indexOf("categoria");
  const iQuien = cab.indexOf("quien");
  const iCuan = cab.indexOf("cuando");
  const idx = filas.findIndex((f, n) => n && (f[iId] || "").trim() === codigo);
  if (idx < 1) return respuesta(res, 404, { ok: false, error: "Ese ingreso ya no está en la lista. Recarga la página." });
  const actual = (filas[idx][iCat] || "").trim().toLowerCase();

  if (accion === "ignorar") {
    // Si ya estaba ignorado, no es un error: se queda como está y se dice.
    if (actual === "ignorado") return respuesta(res, 200, { ok: true, mensaje: "Ese ingreso ya estaba ignorado; se queda abajo, en Ignorados." });
    if (actual !== "") return respuesta(res, 409, { ok: false, error: "Ese movimiento ya está categorizado; no se ignora." });
    if (reclamosF && analizarCsv(reclamosF.texto).slice(1).some((f) => (f[0] || "").trim() === codigo && (f[4] || "").trim().toLowerCase() !== "rechazado")) {
      return respuesta(res, 409, { ok: false, error: "Alguien acaba de decir que es suyo. Mientras se revisa no se puede ignorar." });
    }
    filas[idx][iCat] = "ignorado";
  } else {
    if (actual !== "ignorado") return respuesta(res, 409, { ok: false, error: "Ese ingreso ya no estaba ignorado." });
    filas[idx][iCat] = "";
  }
  if (iQuien >= 0) filas[idx][iQuien] = quien;
  if (iCuan >= 0) filas[idx][iCuan] = hoyIso();
  await escribirFichero(RUTA_EXTRACTOS, escribirCsv(cab, filas.slice(1)),
    `${accion === "ignorar" ? "Ignorado" : "Recuperado"} el ingreso ${codigo} (${quien})`, extF ? extF.sha : undefined);
  return respuesta(res, 200, { ok: true, mensaje: accion === "ignorar" ? "Ignorado. Está abajo, en Ignorados." : "Recuperado." });
}

const num = (v) => {
  const n = Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};

/** Categorizar un extracto: cuota, bote, gasto, personal o ignorado.
 *  Cuota, bote e ignorado se aplican; gasto y personal quedan propuestos hasta que la guardia los confirme.
 *  Un mismo extracto puede cubrir a varias personas: se manda `reparto: [{para, importe, destino}]`. */
async function categorizar(res, cuerpo) {
  const codigo = (cuerpo.codigo || "").toString().trim();
  const categoria = normalizar(cuerpo.categoria || "");
  const quien = (cuerpo.nombre || cuerpo.persona || "").toString().trim();
  const destino = (cuerpo.destino || "").toString().trim();
  const para = (cuerpo.para || cuerpo.miembro || "").toString().trim();
  const DIRECTAS = ["cuota", "bote", "ignorado"];
  const PROPUESTAS = ["gasto", "personal"];
  if (!codigo) return respuesta(res, 400, { ok: false, error: "Falta el movimiento." });
  if (![...DIRECTAS, ...PROPUESTAS].includes(categoria)) return respuesta(res, 400, { ok: false, error: "Esa categoría no existe." });
  if (!quien) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo categoriza." });

  const [configF, extF] = await Promise.all(["config.json", RUTA_EXTRACTOS].map(leerFichero));
  const canonicos = configF ? JSON.parse(configF.texto).miembros || [] : [];
  const nombreQuien = resolverPersona(canonicos, quien) || quien;
  const filas = extF ? analizarCsv(extF.texto) : [];
  if (filas.length < 2) return respuesta(res, 404, { ok: false, error: "Ese movimiento no está en los extractos." });
  const cab = filas[0];
  const col = (c) => cab.indexOf(c);
  if (col("reparto") < 0) return respuesta(res, 500, { ok: false, error: "Los extractos no tienen la columna de reparto. Avísame." });
  const idx = filas.findIndex((f, n) => n && (f[col("id")] || "").trim() === codigo);
  if (idx < 1) return respuesta(res, 404, { ok: false, error: "Ese movimiento no está en los extractos." });
  const fila = filas[idx];
  const importe = Number(String(fila[col("importe")] ?? "").replace(",", ".")) || 0;
  const yaCat = (fila[col("categoria")] || "").trim().toLowerCase();
  if (yaCat && yaCat !== "ignorado") return respuesta(res, 409, { ok: false, error: "Ese movimiento ya está categorizado." });
  // Si alguien ya lo ha reclamado y está pendiente, no se categoriza por otro lado: el mismo dinero no puede ir a dos personas.
  const reclamosF = await leerFichero("datos/reclamos.csv");
  if (reclamosF && analizarCsv(reclamosF.texto).slice(1).some((f) => (f[0] || "").trim() === codigo && (f[4] || "").trim().toLowerCase() !== "rechazado")) {
    return respuesta(res, 409, { ok: false, error: "Ese ingreso ya lo ha reclamado alguien. Revísalo antes de categorizarlo." });
  }

  // Propuestas: se apuntan y las confirma la guardia. No tocan el libro.
  if (PROPUESTAS.includes(categoria)) {
    if (categoria === "gasto" && !destino) return respuesta(res, 400, { ok: false, error: "Dime de qué gasto es." });
    fila[col("propuesta")] = categoria;
    fila[col("quien")] = nombreQuien;
    fila[col("cuando")] = hoyIso();
    await escribirFichero(RUTA_EXTRACTOS, escribirCsv(cab, filas.slice(1)),
      `${nombreQuien} propone marcar ${codigo} como ${categoria}`, extF ? extF.sha : undefined);
    return respuesta(res, 200, { ok: true, pendiente: true, mensaje: "Apuntado. Queda pendiente de que lo mire y lo confirme." });
  }

  // Un extracto puede cubrir a varias personas: reparto, o una sola.
  const partes = Array.isArray(cuerpo.reparto) && cuerpo.reparto.length
    ? cuerpo.reparto.map((x) => ({
        para: (x.para || x.persona || "").toString().trim(),
        importe: num(x.importe),
        destino: (x.destino || destino || "").toString().trim(),
      }))
    : [{ para, importe, destino }];
  if (partes.some((x) => !x.importe || x.importe <= 0)) return respuesta(res, 400, { ok: false, error: "Alguna parte del reparto no tiene un importe válido." });
  const suma = Math.round(partes.reduce((s, x) => s + x.importe, 0) * 100) / 100;
  if (Math.abs(suma - importe) > 1) {
    return respuesta(res, 409, { ok: false, error: `El movimiento es de ${importe.toFixed(2)} y el reparto suma ${suma.toFixed(2)}. Se admite hasta 1 € de diferencia.` });
  }

  // Validar TODAS las partes antes de escribir nada: si una falla, no se apunta ninguna.
  const vistas = new Set();
  for (const parte of partes) {
    if (categoria === "cuota") {
      const mes = parte.destino || "";
      if (!/^\d{4}-\d{2}$/.test(mes)) return respuesta(res, 400, { ok: false, error: "Dime de qué mes es la cuota (AAAA-MM)." });
      const miembro = resolverPersona(canonicos, parte.para);
      if (!miembro) return respuesta(res, 400, { ok: false, error: `No encuentro a ${parte.para || "esa persona"} en la lista.` });
      const clave = `${mes}|${normalizar(miembro)}`;
      if (vistas.has(clave)) return respuesta(res, 409, { ok: false, error: `${miembro} aparece dos veces en el reparto de la cuota de ${mes}.` });
      vistas.add(clave);
      const cuotasF = await leerFichero("datos/cuotas.csv");
      const tabla = cuotasF ? analizarCsv(cuotasF.texto) : [];
      const c = (x) => (tabla[0] || []).indexOf(x);
      if (tabla.length > 1 && tabla.slice(1).some((f) => (f[c("mes")] || "") === mes && normalizar(f[c("persona")] || "") === normalizar(miembro))) {
        return respuesta(res, 409, { ok: false, error: `${miembro} ya tiene la cuota de ${mes} apuntada.` });
      }
    } else if (categoria === "bote") {
      const idBote = parte.destino;
      if (!/^[a-z0-9-]{1,60}$/.test(idBote)) return respuesta(res, 400, { ok: false, error: "Dime de qué bote es." });
      const fichaF = await leerFichero(`botes/${idBote}.json`);
      if (!fichaF) return respuesta(res, 404, { ok: false, error: "Ese bote no existe." });
      const ficha = JSON.parse(fichaF.texto);
      const miembro = resolverPersona((ficha.miembros || []).map((m) => m.toString().trim()), parte.para);
      if (!miembro) return respuesta(res, 400, { ok: false, error: `No encuentro a ${parte.para || "esa persona"} en la lista del bote.` });
    }
  }

  const aplicadas = [];
  for (const parte of partes) {
    if (categoria === "cuota") {
      const mes = parte.destino || "";
      if (!/^\d{4}-\d{2}$/.test(mes)) return respuesta(res, 400, { ok: false, error: "Dime de qué mes es la cuota (AAAA-MM)." });
      const miembro = resolverPersona(canonicos, parte.para);
      if (!miembro) return respuesta(res, 400, { ok: false, error: "No encuentro esa persona en la lista." });
      const cuotasF = await leerFichero("datos/cuotas.csv");
      const tabla = cuotasF ? analizarCsv(cuotasF.texto) : [["mes", "persona", "importe", "fecha_pago", "medio", "nota"]];
      const c = (x) => tabla[0].indexOf(x);
      if (tabla.slice(1).some((f) => (f[c("mes")] || "") === mes && normalizar(f[c("persona")] || "") === normalizar(miembro))) {
        return respuesta(res, 409, { ok: false, error: `${miembro} ya tiene la cuota de ${mes} apuntada.` });
      }
      const nueva = tabla[0].map((nombre) => {
        if (nombre === "mes") return mes;
        if (nombre === "persona") return miembro;
        if (nombre === "importe") return parte.importe.toFixed(2);
        if (nombre === "fecha_pago") return fila[col("fecha")] || hoyIso();
        if (nombre === "medio") return "transferencia";
        if (nombre === "nota") return `extracto:${codigo}`;
        return "";
      });
      await escribirFichero("datos/cuotas.csv", escribirCsv(tabla[0], [...tabla.slice(1), nueva]),
        `Cuota de ${mes} de ${miembro} (${nombreQuien})`, cuotasF ? cuotasF.sha : undefined);
      aplicadas.push({ para: miembro, importe: parte.importe, destino: mes, nuevo: true });
    } else if (categoria === "bote") {
      const idBote = parte.destino;
      if (!/^[a-z0-9-]{1,60}$/.test(idBote)) return respuesta(res, 400, { ok: false, error: "Dime de qué bote es." });
      const fichaF = await leerFichero(`botes/${idBote}.json`);
      if (!fichaF) return respuesta(res, 404, { ok: false, error: "Ese bote no existe." });
      const ficha = JSON.parse(fichaF.texto);
      const miembro = resolverPersona((ficha.miembros || []).map((m) => m.toString().trim()), parte.para);
      if (!miembro) return respuesta(res, 400, { ok: false, error: "No encuentro esa persona en la lista del bote." });
      const pagosF = await leerFichero(`botes/${idBote}.csv`);
      const tabla = pagosF ? analizarCsv(pagosF.texto) : [["fecha", "persona", "importe", "medio", "recibido_por", "nota"]];
      const c = (x) => tabla[0].indexOf(x);
      // Si esa persona ya tiene un pago apuntado por el mismo importe y sin extracto detrás, se enlaza: no se duplica.
      const yaPago = tabla.slice(1).findIndex((f) => normalizar(f[c("persona")] || "") === normalizar(miembro)
        && !(f[c("nota")] || "").includes("extracto:")
        && Math.abs((Number(String(f[c("importe")] ?? "").replace(",", ".")) || 0) - parte.importe) <= 1);
      if (yaPago >= 0) {
        const filaPago = tabla[yaPago + 1];
        filaPago[c("nota")] = [(filaPago[c("nota")] || "").trim(), `extracto:${codigo}`].filter(Boolean).join("; ");
        await escribirFichero(`botes/${idBote}.csv`, escribirCsv(tabla[0], tabla.slice(1)),
          `Enlazado el abono de ${miembro} con su pago en ${ficha.nombre || idBote} (${nombreQuien})`, pagosF ? pagosF.sha : undefined);
        aplicadas.push({ para: miembro, importe: parte.importe, destino: idBote, enlazado: true });
      } else {
        const nueva = tabla[0].map((nombre) => {
          if (nombre === "fecha") return fila[col("fecha")] || hoyIso();
          if (nombre === "persona") return miembro;
          if (nombre === "importe") return parte.importe.toFixed(2);
          if (nombre === "medio") return "transferencia";
          if (nombre === "recibido_por") return miembro;
          if (nombre === "nota") return `extracto:${codigo}`;
          return "";
        });
        await escribirFichero(`botes/${idBote}.csv`, escribirCsv(tabla[0], [...tabla.slice(1), nueva]),
          `Pago de ${miembro} en ${ficha.nombre || idBote} (${nombreQuien})`, pagosF ? pagosF.sha : undefined);
        aplicadas.push({ para: miembro, importe: parte.importe, destino: idBote, nuevo: true });
      }
    }
  }

  // Pago confirmado: el dinero ha llegado al banco y ya está aplicado. Se avisa al móvil de cada persona.
  const esCuota = categoria === "cuota";
  for (const a of aplicadas) {
    await avisar("pago", a.para, {
      titulo: "Pago confirmado",
      cuerpo: esCuota
        ? `${a.importe.toFixed(2).replace(".", ",")} € de la cuota de ${a.destino}.`
        : `${a.importe.toFixed(2).replace(".", ",")} € en ${a.destino}.`,
      url: esCuota ? "/cuota" : `/bote/${a.destino}`,
      etiqueta: esCuota ? "pago-cuota" : `pago-${a.destino}`,
      tipo: "pago",
    }).catch((e) => console.error("Push:", e.message));
  }

  const sobran = Math.round((importe - suma) * 100) / 100;
  fila[col("categoria")] = categoria === "ignorado" ? "ignorado" : categoria;
  fila[col("destino")] = aplicadas.length === 1 ? aplicadas[0].destino : "";
  fila[col("reparto")] = aplicadas.length ? JSON.stringify({ partes: aplicadas, sobran }) : "";
  fila[col("propuesta")] = "";
  fila[col("quien")] = nombreQuien;
  fila[col("cuando")] = hoyIso();
  await escribirFichero(RUTA_EXTRACTOS, escribirCsv(cab, filas.slice(1)),
    `${codigo} categorizado como ${categoria} (${nombreQuien})`, extF ? extF.sha : undefined);
  return respuesta(res, 200, {
    ok: true,
    mensaje: `Apuntado como ${categoria}.`,
    reparto: aplicadas,
    sobran,
  });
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
  await cargarAlias();
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const codigo = (cuerpo.codigo || "").toString().trim();
  const nombre = (cuerpo.nombre || cuerpo.persona || "").toString().trim();
  const destino = ((cuerpo.destino || "cuota").toString().trim() || "cuota");

  const accion = normalizar(cuerpo.accion);
  if (accion === "categorizar") {
    try {
      return await categorizar(res, cuerpo);
    } catch (e) {
      console.error(e);
      return respuesta(res, 500, { ok: false, error: "No he podido categorizarlo. Inténtalo en un rato." });
    }
  }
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
      leerFichero(RUTA_EXTRACTOS),
      leerFichero("datos/reclamos.csv"),
      esOtro ? null : leerFichero(esCuota ? "datos/cuotas.csv" : `botes/${destino}.csv`),
    ]);

    const tablaExtractos = sinIdF ? analizarCsv(sinIdF.texto) : [];
    const cabE = tablaExtractos[0] || [];
    const iDir = cabE.indexOf("direccion");
    const iCatE = cabE.indexOf("categoria");
    // Solo se puede reclamar lo que es una entrada y sigue sin categorizar.
    const filasSin = tablaExtractos.slice(1).filter((f) =>
      (iDir < 0 || (f[iDir] || "entrada").trim().toLowerCase() === "entrada")
      && (iCatE < 0 || (f[iCatE] || "").trim().toLowerCase() === ""));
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
