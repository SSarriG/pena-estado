import { leerFichero, escribirFichero, analizarCsv, escribirCsv, normalizar, respuesta, hoyIso, resolverPersona, cargarAlias } from "../lib/gh.js";
import { avisarGrupo } from "../lib/telegram.js";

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

const eur = (n) => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(n);
const html = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const WEB = process.env.WEB_BASE || "https://pena-estado.vercel.app";
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Reparto de un bote calculado con lo que hay en el fichero ahora mismo (sin depender de estado.json). */
function reparto(meta, pagadoPor) {
  const dentro = (meta.miembros || []).map((m) => m.toString().trim()).filter(Boolean);
  const gastos = Array.isArray(meta.gastos) ? meta.gastos : [];
  const paga = {};
  for (const [k, v] of Object.entries(meta.paga || {})) paga[normalizar(k)] = v;
  const peso = (m) => {
    const v = paga[normalizar(m)];
    if (typeof v === "number") return v;
    const t = String(v || "normal").toLowerCase();
    return t === "doble" ? 2 : t === "mitad" ? 0.5 : 1;
  };
  const toca = {};
  const puesto = {};
  const fuera = {};
  dentro.forEach((m) => {
    toca[normalizar(m)] = 0;
    puesto[normalizar(m)] = 0;
  });
  for (const g of gastos) {
    const importe = r2(g.importe);
    const para = g.para && g.para !== "todos" ? (Array.isArray(g.para) ? g.para : [g.para]).map(normalizar) : null;
    const part = para ? dentro.filter((m) => para.includes(normalizar(m))) : dentro;
    const suma = part.reduce((s, m) => s + peso(m), 0);
    // Sin redondear en cada gasto: se redondea al final, si no el reparto se desvía un céntimo por línea.
    if (suma > 0) for (const m of part) toca[normalizar(m)] = toca[normalizar(m)] + (importe * peso(m)) / suma;
    const q = String(g.puesto_por || "").trim();
    if (q && normalizar(q) !== "cuenta") {
      if (puesto[normalizar(q)] !== undefined) puesto[normalizar(q)] = r2(puesto[normalizar(q)] + importe);
      else fuera[q] = r2((fuera[q] || 0) + importe);
    }
  }
  const detalle = dentro.map((m) => {
    const k = normalizar(m);
    const t = gastos.length ? r2(toca[k] || 0) : r2(meta.aportacion || (meta.coste_total && dentro.length ? meta.coste_total / dentro.length : 0));
    return { nombre: m, toca: t, ha_puesto: puesto[k] || 0, pagado: pagadoPor[k] || 0, debe: r2(t - (puesto[k] || 0) - (pagadoPor[k] || 0)) };
  });
  return { dentro, detalle, fuera, total: r2(gastos.reduce((s, g) => s + r2(g.importe), 0)) };
}

/** Renombrar, repartir y devolver: lo que se hace sobre un bote que ya existe. */
async function cambiarBote(res, accion, cuerpo) {
  const id = (cuerpo.bote || "").toString().trim();
  const entrada = (cuerpo.persona || "").toString().trim();
  if (!/^[a-z0-9-]{1,60}$/.test(id)) return respuesta(res, 400, { ok: false, error: "Dime de qué bote es." });
  if (!entrada) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo cambia." });

  const [configF, fichaF, pagosF] = await Promise.all([leerFichero("config.json"), leerFichero(`botes/${id}.json`), leerFichero(`botes/${id}.csv`)]);
  if (!fichaF) return respuesta(res, 404, { ok: false, error: "Ese bote no existe." });
  const ficha = JSON.parse(fichaF.texto);
  const estado = (ficha.estado || (ficha.cerrado ? "cerrado" : "abierto")).toLowerCase();
  if (estado === "descartado") return respuesta(res, 404, { ok: false, error: "Ese bote ya estaba eliminado." });
  if (estado === "cerrado") return respuesta(res, 409, { ok: false, error: "Ese bote está cerrado; no se toca." });

  const canonicos = configF ? JSON.parse(configF.texto).miembros || [] : [];
  const quien = resolverPersona(canonicos, entrada) || entrada;
  const nombre = ficha.nombre || id;
  const filas = pagosF ? analizarCsv(pagosF.texto) : [];
  const cabecera = filas[0] || ["fecha", "persona", "importe", "medio", "recibido_por", "nota"];
  const pagos = filas.slice(1);
  const iP = cabecera.indexOf("persona");
  const iI = cabecera.indexOf("importe");
  const pagadoPor = {};
  for (const f of pagos) {
    const k = normalizar(iP >= 0 ? f[iP] : "");
    pagadoPor[k] = r2((pagadoPor[k] || 0) + (Number(String(f[iI] ?? "").replace(",", ".")) || 0));
  }
  const guardar = async (que, detalle, mensaje) => {
    ficha.historial = [...(ficha.historial || []), { fecha: hoyIso(), quien, que, detalle }];
    await escribirFichero(`botes/${id}.json`, JSON.stringify(ficha, null, 2) + "\n", mensaje, fichaF.sha);
  };

  if (accion === "renombrar") {
    const nuevo = (cuerpo.nombre || "").toString().trim().slice(0, 80);
    if (!nuevo) return respuesta(res, 400, { ok: false, error: "Ponle un nombre al bote." });
    ficha.nombre = nuevo;
    await guardar("renombrado", `antes ${nombre}`, `Bote ${nombre}: ahora se llama ${nuevo} (${quien})`);
    return respuesta(res, 200, { ok: true, mensaje: `Ahora se llama ${nuevo}.` });
  }

  if (accion === "repartir") {
    if (estado === "a_pagar") return respuesta(res, 409, { ok: false, error: "Ese bote ya está repartido." });
    if (!(ficha.miembros || []).length) return respuesta(res, 400, { ok: false, error: "Falta apuntar quién entra." });
    if (!(ficha.gastos || []).length) return respuesta(res, 400, { ok: false, error: "Todavía no hay gastos que repartir." });
    const { detalle, fuera, total } = reparto(ficha, pagadoPor);
    ficha.estado = "a_pagar";
    await guardar("repartido", eur(total), `Bote repartido: ${nombre} (${quien})`);
    const pagan = detalle.filter((m) => m.debe > 0.005).map((m) => `· ${html(m.nombre)} ${eur(m.debe)}`);
    const vuelve = [
      ...detalle.filter((m) => m.debe < -0.005).map((m) => `· ${html(m.nombre)} ${eur(-m.debe)}`),
      ...Object.entries(fuera).map(([n, i]) => `· ${html(n)} ${eur(i)}`),
    ];
    await avisarGrupo(
      [
        `<b>${html(nombre)}</b> ya está repartido: ${eur(total)} entre ${detalle.length}.`,
        pagan.length ? `\nPagan:\n${pagan.join("\n")}` : "",
        vuelve.length ? `\nSe les devuelve:\n${vuelve.join("\n")}` : "",
        `\n${WEB}/bote/${id}`,
      ]
        .filter(Boolean)
        .join("\n")
    );
    return respuesta(res, 200, { ok: true, mensaje: "Repartido. El grupo ya lo sabe." });
  }

  // devolver
  const importe = r2(cuerpo.importe);
  const { detalle, fuera } = reparto(ficha, pagadoPor);
  const a = resolverPersona([...new Set([...detalle.map((d) => d.nombre), ...Object.keys(fuera)])], (cuerpo.a || "").toString());
  if (!a || importe <= 0) return respuesta(res, 400, { ok: false, error: "Falta a quién se le ha devuelto y cuánto." });
  const d = detalle.find((x) => normalizar(x.nombre) === normalizar(a));
  const leDeben = d ? -d.debe : fuera[a] || 0;
  if (importe > leDeben + 0.005) {
    return respuesta(res, 409, {
      ok: false,
      error: leDeben > 0.005 ? `A ${a} se le deben ${eur(leDeben)}, no ${eur(importe)}.` : `A ${a} no se le debe nada en este bote.`,
    });
  }
  const valores = { fecha: hoyIso(), persona: a, importe: (-importe).toFixed(2), medio: "transferencia", recibido_por: a, nota: `devuelto, lo apuntó ${quien}` };
  await escribirFichero(
    `botes/${id}.csv`,
    escribirCsv(cabecera, [...pagos, cabecera.map((c) => valores[c] ?? "")]),
    `Devuelto en ${nombre}: ${a} ${importe.toFixed(2)} EUR (${quien})`,
    pagosF ? pagosF.sha : undefined
  );
  await avisarGrupo(`${html(a)}, constan devueltos tus ${eur(importe)} de <b>${html(nombre)}</b>. Si no te han llegado, dilo.`);
  return respuesta(res, 200, { ok: true, mensaje: `Apuntado: ${eur(importe)} devueltos a ${a}.` });
}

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
  await cargarAlias();
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const accionBote = normalizar(cuerpo.accion || "");
  if (["renombrar", "repartir", "devolver"].includes(accionBote)) {
    try {
      return await cambiarBote(res, accionBote, cuerpo);
    } catch (e) {
      console.error(e);
      return respuesta(res, 500, { ok: false, error: "No he podido cambiar el bote. Inténtalo en un rato." });
    }
  }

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
