import { respuesta } from "../lib/gh.js";
import { enviar, chatPermitido, chatsPermitidos, descargarFichero, hayToken, configTelegram } from "../lib/telegram.js";
import { entender, hayModelo } from "../lib/entender.js";

const BASE = process.env.WEB_BASE || "https://pena-estado.vercel.app";

const AYUDA = [
  "Soy el bot de la tesorería de la Peña. Lo que sé hacer:",
  "",
  "· <b>estado</b> — cómo va la cuota del mes y los botes.",
  "· <b>estado &lt;bote&gt;</b> — el detalle de un bote.",
  "· <b>he pagado &lt;tu nombre&gt;</b> — avisas de que has pagado la cuota.",
  "· <b>he pagado &lt;tu nombre&gt; &lt;bote&gt;</b> — avisas de un bote.",
  "· <b>crear bote &lt;nombre&gt; | &lt;total&gt; | &lt;uno, dos, tres&gt;</b> — deja el bote en borrador.",
  "· Una <b>foto</b> con el nombre del bote en el pie — la guardo como recibo pendiente.",
  "",
  "Lo que dices que has pagado queda como <i>avisado</i>: se confirma cuando el ingreso llega al banco.",
].join("\n");

function eur(n) {
  return new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(n ?? 0);
}

async function leerEstado() {
  const r = await fetch(`${BASE}/api/estado`, { headers: { "Cache-Control": "no-cache" } });
  if (!r.ok) throw new Error(`estado ${r.status}`);
  return r.json();
}

function resumenCuota(d) {
  const mes = d.mes || {};
  const miembros = d.miembros || [];
  const pagados = miembros.filter((m) => m.estado === "pagado").length;
  const avisados = miembros.filter((m) => m.estado === "avisado" || m.estado === "avisado_vencido");
  const lineas = [
    `<b>Cuota de ${mes.etiqueta || ""}</b>`,
    `Cobrado ${eur(mes.cobrado)} · pendiente ${eur(mes.pendiente)}`,
    `Han pagado ${pagados} de ${miembros.length}`,
  ];
  // Una marca no es un cobro: quien solo ha avisado sale aparte, nunca como pagado.
  const deben = miembros.filter((m) => m.debe > 0 && !avisados.includes(m));
  if ((pagados || avisados.length) && deben.length) lineas.push(`Faltan: ${deben.map((m) => `${m.nombre} ${eur(m.debe)}`).join(", ")}`);
  if (avisados.length) lineas.push(`Dicen que han pagado, sin confirmar: ${avisados.map((m) => m.nombre).join(", ")}`);
  if (mes.avisos && mes.avisos.aviso === "fuerte") {
    lineas.push("⚠️ Hay avisos de hace más de " + (mes.avisos.dias_margen || 3) + " días sin ingreso.");
  }
  if (d.sin_identificar && d.sin_identificar.length) {
    lineas.push(`Ingresos sin asignar: ${d.sin_identificar.length} (${eur(d.sin_identificar.reduce((s, x) => s + x.importe, 0))})`);
  }
  if (d.botes && d.botes.length) {
    lineas.push("", "<b>Botes</b>");
    for (const b of d.botes) {
      const faltan = (b.faltan || []).length;
      lineas.push(`· ${b.nombre}: ${eur(b.recaudado)}${b.objetivo ? " de " + eur(b.objetivo) : ""}${faltan ? ` · faltan ${faltan}` : " · completo"}`);
    }
  }
  lineas.push("", `Quién ha pagado y quién falta: ${BASE}/cuota`);
  if (d.sin_identificar && d.sin_identificar.length) {
    lineas.push(`Ingresos sin dueño: ${BASE}/ingresos`);
  }
  if (d.botes && d.botes.length) lineas.push(`Todos los botes: ${BASE}/botes`);
  return lineas.join("\n");
}

function quienEs(d, nombre) {
  if (!nombre) return null;
  const n = nombre.toString().trim().toLowerCase();
  const lista = d.miembros || [];
  const exacto = lista.find((m) => (m.nombre || "").toLowerCase() === n);
  if (exacto) return exacto;
  const porNombre = lista.filter((m) => (m.nombre || "").toLowerCase().split(" ")[0] === n.split(" ")[0]);
  return porNombre.length === 1 ? porNombre[0] : null;
}

function respuestaDebe(d, nombre) {
  const m = quienEs(d, nombre);
  if (!m) return "No sé quién eres. Dime «cuánto debo, soy ...» con tu nombre.";
  const mes = d.mes || {};
  if (!m.debe || m.debe <= 0) return `No debes nada de ${mes.etiqueta || "la cuota"}.`;
  return `Debes <b>${eur(m.debe)}</b> de ${mes.etiqueta || "la cuota"} (tu parte es ${eur(m.cuota)}).\n\n${BASE}/cuota`;
}

function respuestaFaltan(d) {
  const mes = d.mes || {};
  const faltan = (d.miembros || []).filter((m) => m.debe > 0);
  if (!faltan.length) return `No falta nadie en ${mes.etiqueta || "la cuota"}.`;
  return `Faltan ${faltan.length} en ${mes.etiqueta || "la cuota"}:\n` +
    faltan.map((m) => `· ${m.nombre} ${eur(m.debe)}`).join("\n") + `\n\n${BASE}/cuota`;
}

function respuestaSaldo(d) {
  const banco = d.banco ? ` En el banco: ${eur(d.banco.saldo)}.` : "";
  return `Según el libro hay <b>${eur(d.saldo)}</b>.${banco}\n\n${BASE}/`;
}

function resumenBote(d, buscado) {
  const objetivo = (buscado || "").toString().trim().toLowerCase();
  const b = (d.botes || []).find(
    (x) => (x.id || "").toLowerCase() === objetivo || (x.nombre || "").toLowerCase().includes(objetivo)
  );
  if (!b) return null;
  const lineas = [
    `<b>${b.nombre}</b>`,
    `Recaudado ${eur(b.recaudado)}${b.objetivo ? " de " + eur(b.objetivo) : ""}${b.aportacion ? ` · ${eur(b.aportacion)} por persona` : ""}`,
    `Han pagado ${b.pagan}${(b.faltan || []).length ? ` · faltan ${b.faltan.length}: ${b.faltan.join(", ")}` : " · completo"}`,
  ];
  if (b.avisos && b.avisos.aviso !== "ninguno") {
    lineas.push(`Avisados sin confirmar: ${(b.avisos.recientes || 0) + (b.avisos.vencidos || 0)}`);
  }
  lineas.push("", `Detalle: ${BASE}/bote/${b.id}`);
  return lineas.join("\n");
}

async function apuntarAviso(chatId, persona, bote, importe) {
  const nota = importe ? `dice haber pagado ${Number(importe).toFixed(2).replace(".", ",")} EUR` : "";
  const r = await fetch(`${BASE}/api/marca`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ persona, ambito: bote || "cuota", nota }),
  });
  const d = await r.json().catch(() => ({}));
  const enlace = bote ? `\n\nCómo va: ${BASE}/bote/${bote}` : `\n\nCómo va la cuota: ${BASE}/cuota`;
  if (r.ok) {
    const cuanto = importe ? `Has dicho ${Number(importe).toFixed(2).replace(".", ",")} EUR. ` : "";
    return `Apuntado como aviso, sin confirmar. ${cuanto}${d.mensaje || ""}${enlace}`;
  }
  return `No lo he podido apuntar: ${d.error || r.status}`;
}

async function crearBote(chatId, texto) {
  const partes = texto.split("|").map((p) => p.trim());
  if (partes.length < 3) {
    return "Para crear un bote: <b>crear bote nombre | total | uno, dos, tres</b>";
  }
  const [nombre, total, lista] = partes;
  const miembros = lista.split(",").map((m) => m.trim()).filter(Boolean);
  const r = await fetch(`${BASE}/api/bote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nombre, coste_total: total, miembros, persona: "Bot de la Peña" }),
  });
  const d = await r.json().catch(() => ({}));
  if (r.ok) return `${d.mensaje}\n\nCuando esté publicado: ${BASE}/bote/${d.id}`;
  return `No lo he podido crear: ${d.error || r.status}`;
}

async function recibirFoto(chatId, mensaje) {
  const pie = (mensaje.caption || "").trim();
  const fotos = mensaje.photo || [];
  if (!fotos.length) return;
  if (!pie) {
    await enviar(chatId, "Para guardar la foto necesito saber de qué bote es: mándala otra vez con el nombre del bote en el pie.");
    return;
  }
  try {
    const grande = fotos[fotos.length - 1];
    const { buffer } = await descargarFichero(grande.file_id);
    const datos = `data:image/jpeg;base64,${buffer.toString("base64")}`;
    const r = await fetch(`${BASE}/api/subir`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bote: pie, nombre: (mensaje.from && mensaje.from.first_name) || "Telegram", tipo: "image/jpeg", imagen: datos }),
    });
    const d = await r.json().catch(() => ({}));
    await enviar(chatId, r.ok ? d.mensaje : `No he podido guardar la foto: ${d.error || r.status}`);
  } catch (e) {
    console.error(e);
    await enviar(chatId, "No he podido guardar la foto. Prueba en un rato.");
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cfg = (await configTelegram()) || {};
  const secreto = process.env.TELEGRAM_SECRET || cfg.secreto || "";
  if (!secreto) {
    return respuesta(res, 500, { ok: false, error: "El webhook no tiene secreto configurado." });
  }
  if (req.headers["x-telegram-bot-api-secret-token"] !== secreto) {
    return respuesta(res, 401, { ok: false, error: "No" });
  }
  if (!hayToken()) return respuesta(res, 500, { ok: false, error: "Falta el token del bot." });

  const update = req.body || {};
  const mensaje = update.message || update.edited_message;
  if (!mensaje) return respuesta(res, 200, { ok: true });

  const chatId = String((mensaje.chat && mensaje.chat.id) || "");

  // Primer arranque: si todavía no hay chat configurado, solo devuelvo el id para poder fijarlo.
  if ((await chatsPermitidos()).length === 0) {
    await enviar(chatId, `Chat id: <code>${chatId}</code>. Todavía no está configurado: pásaselo a Sergio.`);
    return respuesta(res, 200, { ok: true });
  }
  if (!(await chatPermitido(chatId))) return respuesta(res, 200, { ok: true });

  try {
    if (mensaje.photo) {
      await recibirFoto(chatId, mensaje);
      return respuesta(res, 200, { ok: true });
    }

    const texto = (mensaje.text || "").trim();
    if (!texto) return respuesta(res, 200, { ok: true });
    const limpio = texto.replace(/^\/([a-zA-Z]+)@[^\s]+/, "/$1");
    const minus = limpio.toLowerCase();

    if (/^\/(start|ayuda|help)\b/.test(minus) || minus === "ayuda") {
      await enviar(chatId, AYUDA);
      return respuesta(res, 200, { ok: true });
    }

    if (minus === "estado" || minus === "/estado" || minus.startsWith("estado ") || minus.startsWith("/estado ")) {
      const resto = minus.replace(/^\/?estado\s*/, "").trim();
      const d = await leerEstado();
      const respuestaTexto = resto ? resumenBote(d, resto) || `No encuentro ningún bote que se llame «${resto}».` : resumenCuota(d);
      await enviar(chatId, respuestaTexto);
      return respuesta(res, 200, { ok: true });
    }

    const pagado = minus.match(/^\/?(he pagado|pagado|ya he pagado)\s+(.+)$/);
    if (pagado) {
      const resto = texto.replace(/^\/?(he pagado|pagado|ya he pagado)\s+/i, "").trim();
      const partes = resto.split(/\s+en\s+|\s+/);
      let bote = null;
      let persona = resto;
      const idx = resto.toLowerCase().lastIndexOf(" en ");
      if (idx > 0) {
        persona = resto.slice(0, idx).trim();
        bote = resto.slice(idx + 4).trim().toLowerCase().replace(/\s+/g, "-");
      }
      await enviar(chatId, await apuntarAviso(chatId, persona, bote));
      return respuesta(res, 200, { ok: true });
    }

    const crear = minus.match(/^\/?crear bote\s+(.+)$/);
    if (crear) {
      const resto = texto.replace(/^\/?crear bote\s+/i, "");
      await enviar(chatId, await crearBote(chatId, resto));
      return respuesta(res, 200, { ok: true });
    }

    // Sin comando reconocido: si hay modelo, que traduzca la frase a una de las acciones de siempre.
    // Va con contexto: sin saber quién habla ni qué hay abierto, solo puede devolver preguntas.
    const ahora = hayModelo() ? await leerEstado().catch(() => ({})) : {};
    const intencion = hayModelo()
      ? await entender(texto, {
          hoy: new Date().toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", dateStyle: "full" }),
          quien_habla: (mensaje.from && mensaje.from.first_name) || null,
          miembros: (ahora.miembros || []).map((m) => m.nombre),
          cuota: ahora.mes ? ahora.mes.etiqueta : null,
          botes_abiertos: (ahora.botes || []).filter((b) => !b.cerrado).map((b) => b.nombre),
        })
      : null;
    if (!intencion || intencion.accion === "ninguna") {
      await enviar(
        chatId,
        // Las cifras salen del libro: si la pregunta trae una que la persona no ha escrito, no se enseña.
        intencion && intencion.pregunta && (String(intencion.pregunta).match(/\d+/g) || []).every((n) => texto.includes(n))
          ? intencion.pregunta
          : "No te he entendido. Escribe <b>ayuda</b> y te digo lo que sé hacer."
      );
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "ayuda") {
      await enviar(chatId, AYUDA);
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "nada") {
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "saldo") {
      const d = await leerEstado();
      await enviar(chatId, respuestaSaldo(d));
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "cuanto_debo") {
      const d = await leerEstado();
      const quien = (intencion.persona || (mensaje.from && mensaje.from.first_name) || "").toString();
      await enviar(chatId, respuestaDebe(d, quien));
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "quien_falta") {
      const d = await leerEstado();
      await enviar(chatId, respuestaFaltan(d));
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "quitar_persona") {
      const d = await leerEstado();
      const persona = (intencion.persona || "").toString().trim();
      const bote = (intencion.bote || "").toString().trim().toLowerCase().replace(/\s+/g, "-");
      if (!persona) {
        await enviar(chatId, "¿A quién quito? Dime el nombre y de qué bote.");
        return respuesta(res, 200, { ok: true });
      }
      const abiertos = (d.botes || []).filter((b) => !b.cerrado);
      const elegido = bote
        ? abiertos.find((b) => (b.id || "").toLowerCase() === bote || (b.nombre || "").toLowerCase().includes(bote.replace(/-/g, " ")))
        : null;
      if (!elegido) {
        if (abiertos.length === 1) {
          // solo hay uno: no hace falta preguntar
        } else if (!abiertos.length) {
          await enviar(chatId, "Ahora mismo no hay ningún bote abierto.");
          return respuesta(res, 200, { ok: true });
        } else {
          await enviar(
            chatId,
            `¿De qué bote quito a ${persona}? ${abiertos.map((b) => b.nombre).join(", ")}.`
          );
          return respuesta(res, 200, { ok: true });
        }
      }
      const destino = elegido || abiertos[0];
      const r = await fetch(`${BASE}/api/miembros`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bote: destino.id, nombre: persona, accion: "quitar", persona: (mensaje.from && mensaje.from.first_name) || "Telegram" }),
      });
      const dd = await r.json().catch(() => ({}));
      await enviar(chatId, r.ok ? `${dd.mensaje || "Hecho."}\n\n${BASE}/bote/${destino.id}` : `No lo he podido quitar: ${dd.error || r.status}`);
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "estado" || intencion.accion === "estado_bote") {
      const d = await leerEstado();
      const buscado = (intencion.bote || "").toString().trim();
      const texto = buscado ? resumenBote(d, buscado) || `No encuentro ningún bote que se llame «${buscado}».` : resumenCuota(d);
      await enviar(chatId, texto);
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "pago_en_mano") {
      const persona = (intencion.persona || "").toString().trim();
      const importe = intencion.importe === null || intencion.importe === undefined ? null : Number(intencion.importe);
      if (!persona || !Number.isFinite(importe) || importe <= 0) {
        await guardarContexto(chatId, {
          pregunta: "¿Quién te ha pagado y cuánto, en mano?",
          intencion: { persona: persona || null, importe: Number.isFinite(importe) ? importe : null, bote: intencion.bote || null },
          texto_original: texto.slice(0, 200),
        }).catch(() => {});
        await enviar(chatId, "¿Quién te ha pagado y cuánto, en mano?");
        return respuesta(res, 200, { ok: true });
      }
      const bote = (intencion.bote || "").toString().trim().toLowerCase().replace(/\s+/g, "-") || null;
      const quienRecibe = (mensaje.from && mensaje.from.first_name) || "Telegram";
      const r = await fetch(`${BASE}/api/mano`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persona, importe, bote, recibido_por: quienRecibe }),
      });
      const d = await r.json().catch(() => ({}));
      await enviar(chatId, r.ok ? `${d.mensaje}\n\n${bote ? BASE + "/bote/" + bote : BASE + "/cuota"}` : `No he podido apuntarlo: ${d.error || r.status}`);
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "aviso_pago") {
      const persona = (intencion.persona || "").toString().trim();
      if (!persona) {
        await enviar(chatId, "¿Quién ha pagado? Dime tu nombre.");
        return respuesta(res, 200, { ok: true });
      }
      const bote = (intencion.bote || "").toString().trim().toLowerCase().replace(/\s+/g, "-") || null;
      const importe = intencion.importe === null || intencion.importe === undefined ? null : Number(intencion.importe);
      await enviar(chatId, await apuntarAviso(chatId, persona, bote, Number.isFinite(importe) ? importe : null));
      return respuesta(res, 200, { ok: true });
    }

    if (intencion.accion === "crear_bote") {
      const nombre = (intencion.nombre_bote || "").toString().trim();
      const miembros = Array.isArray(intencion.miembros) ? intencion.miembros : [];
      const total = intencion.total === null || intencion.total === undefined ? "" : String(intencion.total);
      if (!nombre) {
        await enviar(chatId, "¿De qué es el bote? Dímelo y lo creo.");
        return respuesta(res, 200, { ok: true });
      }
      await enviar(chatId, await crearBote(chatId, `${nombre} | ${total} | ${miembros.join(", ")}`));
      return respuesta(res, 200, { ok: true });
    }

    await enviar(chatId, "No te he entendido. Escribe <b>ayuda</b> y te digo lo que sé hacer.");
    return respuesta(res, 200, { ok: true });
  } catch (e) {
    console.error(e);
    try {
      await enviar(chatId, "Algo se ha roto por dentro. Prueba otra vez en un rato.");
    } catch {}
    return respuesta(res, 200, { ok: true });
  }
}
