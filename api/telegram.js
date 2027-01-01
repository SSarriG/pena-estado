import { analizarCsv, leerFichero, normalizar, resolverPersona, respuesta, cargarAlias } from "../lib/gh.js";
import { enviar, chatPermitido, chatsPermitidos, descargarFichero, hayToken, configTelegram, leerContexto, guardarContexto, borrarContexto } from "../lib/telegram.js";
import { entender, hayModelo, ultimoError } from "../lib/entender.js";
import { apuntarContexto, contextoParaElModelo } from "../lib/contexto.js";
import { transcribirBuffer } from "../lib/audio.js";

const BASE = process.env.WEB_BASE || "https://pena-estado.vercel.app";

const AYUDA = [
  "Soy el bot de la tesorería de la Peña. Lo que sé hacer:",
  "",
  "· <b>estado</b> — cómo va la cuota del mes y los botes.",
  "· <b>estado &lt;bote&gt;</b> — el detalle de un bote.",
  "· <b>he pagado &lt;tu nombre&gt;</b> — avisas de que has pagado la cuota.",
  "· <b>he pagado &lt;tu nombre&gt; &lt;bote&gt;</b> — avisas de un bote.",
  "· <b>crear bote &lt;nombre&gt; | &lt;total&gt; | &lt;uno, dos, tres&gt;</b> — lo crea y sale en la página.",
  "· <b>añade a alguien a un bote</b> — «añade a María como invitada a la cena».",
  "· <b>elimina el bote &lt;nombre&gt;</b> — te lo confirma antes de quitarlo.",
  "· Un <b>audio</b> — lo escucho y hago lo mismo que si lo escribieras.",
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

async function resumenCuota(d) {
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
  // Si hay movimientos sin dueño, se dice: puede que alguno sea el pago del que pregunta.
  const sinDueno = (d.sin_identificar || []).filter((x) => x.estado !== "ignorado");
  if (sinDueno.length) {
    lineas.push(`Hay ${sinDueno.length === 1 ? "1 movimiento" : `${sinDueno.length} movimientos`} sin asignar (${eur(sinDueno.reduce((s, x) => s + x.importe, 0))}), puede que alguno sea suyo.`);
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

/** Frases que dicen de verdad que alguien ha pagado. Un importe suelto no lo dice. */
const VERBO_PAGO = /\b(he pagado|ya pagu[eé]|pagu[eé]|pagado|pag[oó]|he ingresado|ingres[eé]|he transferido|transfer[ií]|he mandado|mand[eé]|he hecho la transferencia|te he dado|me ha dado|me han dado|me ha pagado|me han pagado|he soltado|he puesto|he adelantado|he abonado|abon[eé]|ha pagado|han pagado)\b/i;

/** El nombre de un bote como lo diría alguien: sin artículos, sin «bote» y sin acentos de más. */
function llanoBote(t) {
  return (t || "")
    .toString()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(el|la|los|las|un|una|de|del|al|bote|botes)\b/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** El id del bote que ha dicho, buscándolo entre los abiertos; si no está, lo que haya escrito tal cual. */
function idBote(abiertos, texto) {
  const escrito = (texto || "").toString().trim();
  if (!escrito) return null;
  const b = buscarBote(abiertos, escrito);
  return b ? b.id : escrito.toLowerCase().replace(/\s+/g, "-");
}

/** El bote abierto al que se refiere: «cena de hoy», «el de la cena», «al de hoy». */
function buscarBote(abiertos, texto) {
  const escrito = (texto || "").toString().trim();
  if (!escrito) return null;
  const porId = abiertos.find((b) => (b.id || "").toLowerCase() === escrito.toLowerCase().replace(/\s+/g, "-"));
  if (porId) return porId;
  const q = llanoBote(escrito);
  if (!q) return null;
  return abiertos.find((b) => {
    const n = llanoBote(b.nombre || b.id);
    return n === q || n.includes(q) || q.includes(n);
  }) || null;
}

/** El miembro del libro, se escriba como se escriba: «ruben» y «Rubén» son la misma persona. */
function quienEs(d, nombre) {
  const lista = d.miembros || [];
  const nombres = lista.map((m) => m.nombre);
  const escrito = (nombre || "").toString().trim();
  const cual = resolverPersona(nombres, escrito) || resolverPersona(nombres, escrito.split(/\s+/)[0]);
  return lista.find((m) => m.nombre === cual) || null;
}

/** Pregunta algo y lo recuerda 15 minutos, para entender la respuesta aunque sea solo «sí» o «los debe». */
async function preguntar(chatId, mensaje, pregunta, intencion = {}, enviarFn = enviar) {
  await guardarContexto(chatId, {
    pregunta,
    intencion,
    texto_original: (mensaje.text || "").slice(0, 200),
    de: (mensaje.from && mensaje.from.id) || null,
  }).catch((e) => console.error("No he podido guardar la pregunta:", e.message));
  await enviarFn(chatId, pregunta);
}

/** Qué se pierde al eliminar un bote, con los datos del libro. */
async function preguntaEliminar(b) {
  const van = (b.miembros_detalle || []).length;
  const f = await leerFichero("datos/marcas.csv");
  const [cab = [], ...marcas] = f ? analizarCsv(f.texto) : [];
  const avisan = new Set(
    marcas
      .filter((m) => normalizar(m[cab.indexOf("ambito")]) === b.id && normalizar(m[cab.indexOf("estado")]) === "sin_confirmar")
      .map((m) => normalizar(m[cab.indexOf("persona")]))
  ).size;
  const gastos = (b.gastos || []).length;
  const tiene = [
    van ? `${van === 1 ? "va 1 persona" : `van ${van}`}` : "",
    avisan ? `${avisan} ${avisan === 1 ? "dice que ha pagado" : "dicen que han pagado"}` : "",
    gastos ? `hay ${gastos} ${gastos === 1 ? "gasto" : "gastos"} (${eur(b.coste_total)})` : "",
  ].filter(Boolean);
  const lista = tiene.length > 1 ? `${tiene.slice(0, -1).join(", ")} y ${tiene[tiene.length - 1]}` : tiene[0];
  return `¿Elimino <b>${b.nombre}</b>?${lista ? ` Ojo, ${lista}.` : ""} Deja de salir en la página.`;
}

function respuestaDebe(d, nombre, quienHabla) {
  const m = quienEs(d, nombre);
  if (!m) return "No sé quién eres. Dime «cuánto debo, soy ...» con tu nombre.";
  const mes = d.mes || {};
  const yo = quienEs(d, quienHabla);
  if (quienHabla !== undefined && m !== yo) {
    if (!m.debe || m.debe <= 0) return `Según el libro, ${m.nombre} no debe nada de ${mes.etiqueta || "la cuota"}.`;
    return `Según el libro, ${m.nombre} debe <b>${eur(m.debe)}</b> de ${mes.etiqueta || "la cuota"}.\n\n${BASE}/cuota`;
  }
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

async function resumenBote(d, buscado) {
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
  // Los movimientos sin dueño también se dicen aquí: el pago de alguien puede estar entre ellos.
  const sinDueno = (d.sin_identificar || []).filter((x) => x.estado !== "ignorado");
  if (sinDueno.length) {
    lineas.push(`Hay ${sinDueno.length === 1 ? "1 movimiento" : `${sinDueno.length} movimientos`} sin asignar (${eur(sinDueno.reduce((s, x) => s + x.importe, 0))}), puede que alguno sea suyo.`);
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
  if (r.ok) return `${d.mensaje}\n\nSe ve en un minuto: ${BASE}/bote/${d.id}`;
  return `No lo he podido crear: ${d.error || r.status}`;
}

/** Un audio del grupo: se baja de Telegram y se pasa a texto con el mismo Groq de siempre. */
async function transcribir(audio) {
  if (!audio || !audio.file_id) return "";
  try {
    const { buffer } = await descargarFichero(audio.file_id);
    const { texto, error } = await transcribirBuffer(buffer, audio.mime_type || "audio/ogg");
    if (error) console.error("Audio:", error);
    return texto || "";
  } catch (e) {
    console.error("Audio:", e.message);
    return "";
  }
}

async function recibirFoto(chatId, mensaje) {
  const pie = (mensaje.caption || "").trim();
  const fotos = mensaje.photo || [];
  if (!fotos.length) return;
  if (!pie) {
    await enviarA(chatId, "Para guardar la foto necesito saber de qué bote es: mándala otra vez con el nombre del bote en el pie.");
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
    await enviarA(chatId, r.ok ? d.mensaje : `No he podido guardar la foto: ${d.error || r.status}`);
  } catch (e) {
    console.error(e);
    await enviarA(chatId, "No he podido guardar la foto. Prueba en un rato.");
  }
}

export default async function handler(req, res) {
  await cargarAlias();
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

  // Modo simulado (para probar sin mandar nada al grupo): las respuestas se devuelven en la respuesta HTTP.
  const simulado = Boolean(update.simulado);
  const salida = [];
  let intencionVista = null;
  const enviarA = async (destino, texto, opciones) => {
    if (simulado) {
      salida.push(String(texto));
      return { ok: true, simulado: true };
    }
    return enviar(destino, texto, opciones);
  };
  const responder = (r, codigo, datos) =>
    respuesta(res, codigo, simulado ? { ...datos, simulado: true, respuestas: salida, intencion: intencionVista, errorModelo: ultimoError } : datos);

  // Primer arranque: si todavía no hay chat configurado, solo devuelvo el id para poder fijarlo.
  if ((await chatsPermitidos()).length === 0) {
    await enviarA(chatId, `Chat id: <code>${chatId}</code>. Todavía no está configurado: pásaselo a Sergio.`);
    return responder(res, 200, { ok: true });
  }
  if (!(await chatPermitido(chatId))) return responder(res, 200, { ok: true });

  try {
    if (mensaje.photo) {
      await recibirFoto(chatId, mensaje);
      return responder(res, 200, { ok: true });
    }

    let texto = (mensaje.text || "").trim();
    // Un audio se pasa a texto y sigue el mismo camino que si lo hubiera escrito.
    const audio = mensaje.voice || mensaje.audio || null;
    if (!texto && audio) {
      texto = await transcribir(audio);
      if (!texto) {
        await enviarA(chatId, "No he podido entender el audio. Prueba a repetirlo, o escríbelo.");
        return responder(res, 200, { ok: true });
      }
    }
    if (!texto) return responder(res, 200, { ok: true });
    const limpio = texto.replace(/^\/([a-zA-Z]+)@[^\s]+/, "/$1");
    const minus = limpio.toLowerCase();

    if (/^\/(start|ayuda|help)\b/.test(minus) || minus === "ayuda") {
      await enviarA(chatId, AYUDA);
      return responder(res, 200, { ok: true });
    }

    if (minus === "estado" || minus === "/estado" || minus.startsWith("estado ") || minus.startsWith("/estado ")) {
      const resto = minus.replace(/^\/?estado\s*/, "").trim();
      const d = await leerEstado();
      const respuestaTexto = resto ? (await resumenBote(d, resto)) || `No encuentro ningún bote que se llame «${resto}».` : await resumenCuota(d);
      await enviarA(chatId, respuestaTexto);
      return responder(res, 200, { ok: true });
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
      await enviarA(chatId, await apuntarAviso(chatId, persona, bote));
      return responder(res, 200, { ok: true });
    }

    const crear = minus.match(/^\/?crear bote\s+(.+)$/);
    if (crear) {
      const resto = texto.replace(/^\/?crear bote\s+/i, "");
      await enviarA(chatId, await crearBote(chatId, resto));
      return responder(res, 200, { ok: true });
    }

    // Sin comando reconocido: si hay modelo, que traduzca la frase a una de las acciones de siempre.
    // Va con contexto: sin saber quién habla ni qué hay abierto, solo puede devolver preguntas.
    const ahora = hayModelo() ? await leerEstado().catch(() => ({})) : {};
    const pendiente = hayModelo() ? await leerContexto(chatId) : null;
    const intencion = hayModelo()
      ? await entender(texto, {
          hoy: new Date().toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", dateStyle: "full" }),
          quien_habla: (mensaje.from && mensaje.from.first_name) || null,
          miembros: (ahora.miembros || []).map((m) => m.nombre),
          cuota: ahora.mes ? ahora.mes.etiqueta : null,
          botes_abiertos: (ahora.botes || []).filter((b) => !b.cerrado).map((b) => b.nombre),
          // Lo que la gente ha contado de cada bote y del mes: sirve para entender de qué habla.
          apuntes: await contextoParaElModelo((ahora.botes || []).filter((b) => !b.cerrado), ahora.mes && ahora.mes.id),
          ...(pendiente
            ? { pregunta_pendiente: { pregunta: pendiente.pregunta, frase_original: pendiente.texto_original, intencion: pendiente.intencion } }
            : {}),
        })
      : null;
    intencionVista = intencion;
    const previa = (pendiente && pendiente.intencion) || {};
    // La respuesta suele venir sin los datos: se completan con los de la pregunta, si habla de la misma persona.
    if (intencion && pendiente && (!intencion.persona || normalizar(intencion.persona) === normalizar(previa.persona))) {
      for (const c of ["persona", "importe", "bote"]) if (intencion[c] === null || intencion[c] === undefined) intencion[c] = previa[c] ?? null;
    }
    // Un «sí» o un «no» a secas no elige entre dos opciones: no se deja que el modelo lo decida.
    const dudoso = / o los debe\?$/.test((pendiente && pendiente.pregunta) || "") || / o sí a que los debe\?$/.test((pendiente && pendiente.pregunta) || "");
    if (intencion && pendiente && /^(si+|sip|vale|ok|okey|dale|venga|claro|eso|eso es)[\s.,!]*$/.test(normalizar(texto))) intencion.accion = "confirmar";
    if (intencion && dudoso && /^no+[\s.,!]*$/.test(normalizar(texto))) intencion.accion = "cancelar";
    // Si el modelo ya ha hecho esa pregunta sin rellenar el nombre o la cifra, se sacan de ella para recordarlos.
    const suya = intencion && /^¿(.+?) ha pagado ([\d.,]+) ?€ o los debe\?$/.exec(intencion.pregunta || "");
    if (suya && texto.includes(suya[2])) {
      intencion.persona = intencion.persona || suya[1];
      intencion.importe = intencion.importe ?? Number(suya[2].replace(",", "."));
    }
    const importeDicho = intencion ? Number(intencion.importe) : NaN;
    // Con un nombre y una cifra pero sin decir qué ha pasado, no se apunta nada: se pregunta.
    if (
      intencion && (!pendiente || (dudoso && /\d/.test(texto))) && ["ninguna", "aviso_pago", "pago_en_mano"].includes(intencion.accion) && intencion.persona && importeDicho > 0 &&
      !/pag|dado|dio|mano|cobr|recib|efectivo|ingres|transfer|bizum|deb|pas[ao]|pus|solt|entreg/.test(normalizar(texto))
    ) {
      const cifra = Number.isInteger(importeDicho) ? String(importeDicho) : importeDicho.toFixed(2).replace(".", ",");
      await preguntar(chatId, mensaje, `¿${intencion.persona} ha pagado ${cifra} € o los debe?`, { persona: intencion.persona, importe: importeDicho, bote: intencion.bote || null }, enviarA);
      return responder(res, 200, { ok: true });
    }
    if (pendiente && intencion && !["nada", "ninguna", "confirmar"].includes(intencion.accion)) await borrarContexto(chatId).catch(() => {});

    if (intencion && intencion.accion === "cancelar") {
      if (pendiente) await enviarA(chatId, previa.accion === "eliminar_bote" ? "Vale, el bote se queda." : "Vale, no apunto nada.");
      return responder(res, 200, { ok: true });
    }

    if (intencion && intencion.accion === "confirmar") {
      if (!pendiente) return responder(res, 200, { ok: true });
      if (previa.accion === "eliminar_bote" && previa.id) {
        // Solo vale el sí de quien lo pidió: en un grupo, el «sí» de otro puede ir con otra cosa.
        if (pendiente.de !== ((mensaje.from && mensaje.from.id) || null)) return responder(res, 200, { ok: true });
        await borrarContexto(chatId).catch(() => {});
        const r = await fetch(`${BASE}/api/bote`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accion: "descartar", bote: previa.id, persona: (mensaje.from && mensaje.from.first_name) || "Telegram" }),
        });
        const dd = await r.json().catch(() => ({}));
        await enviarA(chatId, r.ok ? dd.mensaje : `No lo he eliminado: ${dd.error || r.status}`);
        return responder(res, 200, { ok: true });
      }
      await preguntar(chatId, mensaje, dudoso ? "¿Sí a que ha pagado, o sí a que los debe?" : pendiente.pregunta, previa, {}, enviarA);
      return responder(res, 200, { ok: true });
    }

    if (!intencion || intencion.accion === "ninguna") {
      // Las cifras salen del libro: si la pregunta trae una que la persona no ha escrito, no se enseña.
      if (intencion && intencion.pregunta && (String(intencion.pregunta).match(/\d+/g) || []).every((n) => texto.includes(n))) {
        await preguntar(chatId, mensaje, intencion.pregunta, { persona: intencion.persona || null, importe: intencion.importe ?? null, bote: intencion.bote || null }, enviarA);
      } else {
        await enviarA(chatId, "No te he entendido. Escribe <b>ayuda</b> y te digo lo que sé hacer.");
      }
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "apunte") {
      const d = await leerEstado();
      const nota = (intencion.nota || texto).toString().trim();
      const quien = (mensaje.from && mensaje.from.first_name) || "alguien";
      const buscado = normalizar(intencion.bote || "").replace(/^(el )?bote (de |del )?(la |el |los |las )?/, "");
      const abiertos = (d.botes || []).filter((b) => !b.cerrado);
      const bote = buscado
        ? abiertos.find((b) => normalizar(b.id) === buscado) || abiertos.find((b) => normalizar(b.nombre).includes(buscado))
        : null;
      if (bote) {
        await apuntarContexto("bote", bote.id, bote.nombre, nota, quien);
        await enviarA(chatId, `Vale, lo tengo en cuenta para ${bote.nombre}.`);
      } else if (!buscado && d.mes && d.mes.id) {
        await apuntarContexto("cuota", d.mes.id, d.mes.id, nota, quien);
        await enviarA(chatId, `Vale, lo tengo en cuenta para la cuota de ${d.mes.etiqueta || d.mes.id}.`);
      } else {
        await enviarA(chatId, "Vale, pero no sé de qué bote me hablas. ¿Cuál es?");
      }
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "ayuda") {
      await enviarA(chatId, AYUDA);
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "nada") {
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "saldo") {
      const d = await leerEstado();
      await enviarA(chatId, respuestaSaldo(d));
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "cuanto_debo") {
      const d = await leerEstado();
      const quien = (intencion.persona || (mensaje.from && mensaje.from.first_name) || "").toString();
      const texto = respuestaDebe(d, quien, (mensaje.from && mensaje.from.first_name) || "");
      await enviarA(chatId, dudoso ? `Vale, no apunto ningún pago. ${texto}` : texto);
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "quien_falta") {
      const d = await leerEstado();
      await enviarA(chatId, respuestaFaltan(d));
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "eliminar_bote") {
      const d = await leerEstado();
      const abiertos = (d.botes || []).filter((b) => !b.cerrado);
      if (!abiertos.length) {
        await enviarA(chatId, "Ahora mismo no hay ningún bote abierto.");
        return responder(res, 200, { ok: true });
      }
      const buscado = normalizar(intencion.bote).replace(/^(el )?bote (de |del )?(la |el |los |las )?/, "");
      const iguales = abiertos.filter((b) => b.id === buscado.replace(/[^a-z0-9]+/g, "-") || normalizar(b.nombre) === buscado);
      const parecidos = buscado ? (iguales.length ? iguales : abiertos.filter((b) => normalizar(b.nombre).includes(buscado))) : abiertos;
      if (parecidos.length !== 1) {
        const lista = (parecidos.length ? parecidos : abiertos).map((b) => b.nombre).join(", ");
        await preguntar(chatId, mensaje, `${parecidos.length ? "" : "No encuentro ese bote. "}¿Cuál elimino? ${lista}.`, { accion: "eliminar_bote" }, enviarA);
        return responder(res, 200, { ok: true });
      }
      const b = parecidos[0];
      if (b.recaudado > 0) {
        await enviarA(chatId, `En <b>${b.nombre}</b> ya han entrado ${eur(b.recaudado)}. No lo puedo eliminar: que lo mire el tesorero.\n\n${BASE}/bote/${b.id}`);
        return responder(res, 200, { ok: true });
      }
      await preguntar(chatId, mensaje, await preguntaEliminar(b), { accion: "eliminar_bote", id: b.id, bote: b.nombre }, enviarA);
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "anadir_persona") {
      const d = await leerEstado();
      const persona = (intencion.persona || "").toString().trim();
      const abiertos = (d.botes || []).filter((b) => !b.cerrado);
      if (!persona) {
        await preguntar(chatId, mensaje, "¿A quién añado? Dime el nombre.", { accion: "anadir_persona", bote: intencion.bote || null }, enviarA);
        return responder(res, 200, { ok: true });
      }
      let destino = buscarBote(abiertos, intencion.bote);
      if (!destino) {
        if (!abiertos.length) {
          await enviarA(chatId, "Ahora mismo no hay ningún bote abierto.");
          return responder(res, 200, { ok: true });
        }
        if (abiertos.length > 1) {
          await preguntar(chatId, mensaje, `¿A qué bote añado a ${persona}? ${abiertos.map((b) => b.nombre).join(", ")}.`, { accion: "anadir_persona", persona }, enviarA);
          return responder(res, 200, { ok: true });
        }
        destino = abiertos[0];
      }
      const r = await fetch(`${BASE}/api/miembros`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bote: destino.id, nombre: persona, accion: "anadir", persona: (mensaje.from && mensaje.from.first_name) || "Telegram" }),
      });
      const dd = await r.json().catch(() => ({}));
      if (!r.ok) {
        await enviarA(chatId, `No he podido añadirla: ${dd.error || r.status}`);
        return responder(res, 200, { ok: true });
      }
      const yaEstaba = (dd.mensaje || "").toLowerCase().includes("ya así");
      const suyo = (destino.miembros_detalle || []).find((x) => normalizar(x.nombre) === normalizar(persona));
      const toca = suyo && suyo.toca > 0 ? ` Le tocan <b>${eur(suyo.toca)}</b>.` : "";
      const aviso = destino.fase === "a_pagar" ? " Ojo: el bote ya estaba repartido, así que cambia lo que paga cada uno." : "";
      await enviarA(chatId, yaEstaba
        ? `${persona} ya estaba en <b>${destino.nombre}</b>.\n\n${BASE}/bote/${destino.id}`
        : `Apuntado: ${persona} va en <b>${destino.nombre}</b>.${toca}${aviso}\n\n${BASE}/bote/${destino.id}`);
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "quitar_persona") {
      const d = await leerEstado();
      const persona = (intencion.persona || "").toString().trim();
      const bote = (intencion.bote || "").toString().trim().toLowerCase().replace(/\s+/g, "-");
      if (!persona) {
        await preguntar(chatId, mensaje, "¿A quién quito? Dime el nombre y de qué bote.", { bote: intencion.bote || null }, enviarA);
        return responder(res, 200, { ok: true });
      }
      const abiertos = (d.botes || []).filter((b) => !b.cerrado);
      const elegido = buscarBote(abiertos, bote);
      if (!elegido) {
        if (abiertos.length === 1) {
          // solo hay uno: no hace falta preguntar
        } else if (!abiertos.length) {
          await enviarA(chatId, "Ahora mismo no hay ningún bote abierto.");
          return responder(res, 200, { ok: true });
        } else {
          await preguntar(chatId, mensaje, `¿De qué bote quito a ${persona}? ${abiertos.map((b) => b.nombre).join(", ")}.`, { persona }, enviarA);
          return responder(res, 200, { ok: true });
        }
      }
      const destino = elegido || abiertos[0];
      const r = await fetch(`${BASE}/api/miembros`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bote: destino.id, nombre: persona, accion: "quitar", persona: (mensaje.from && mensaje.from.first_name) || "Telegram" }),
      });
      const dd = await r.json().catch(() => ({}));
      await enviarA(chatId, r.ok ? `${dd.mensaje || "Hecho."}\n\n${BASE}/bote/${destino.id}` : `No lo he podido quitar: ${dd.error || r.status}`);
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "estado" || intencion.accion === "estado_bote") {
      const d = await leerEstado();
      const buscado = (intencion.bote || "").toString().trim();
      const texto = buscado ? (await resumenBote(d, buscado)) || `No encuentro ningún bote que se llame «${buscado}».` : await resumenCuota(d);
      await enviarA(chatId, texto);
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "pago_en_mano") {
      const persona = (intencion.persona || "").toString().trim();
      const importe = intencion.importe === null || intencion.importe === undefined ? null : Number(intencion.importe);
      if (!persona || !Number.isFinite(importe) || importe <= 0) {
        await preguntar(chatId, mensaje, "¿Quién te ha pagado y cuánto, en mano?", {
          persona: persona || null,
          importe: Number.isFinite(importe) && importe > 0 ? importe : null,
          bote: intencion.bote || null,
        }, enviarA);
        return responder(res, 200, { ok: true });
      }
      const abiertosMano = ((await leerEstado().catch(() => ({}))).botes || []).filter((b) => !b.cerrado);
      const bote = idBote(abiertosMano, intencion.bote);
      const quienRecibe = (mensaje.from && mensaje.from.first_name) || "Telegram";
      const r = await fetch(`${BASE}/api/mano`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persona, importe, bote, recibido_por: quienRecibe }),
      });
      const d = await r.json().catch(() => ({}));
      await enviarA(chatId, r.ok ? `${d.mensaje}\n\n${bote ? BASE + "/bote/" + bote : BASE + "/cuota"}` : `No he podido apuntarlo: ${d.error || r.status}`);
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "aviso_pago") {
      // Un importe con un comercio no es un aviso de pago. Sin una frase que lo diga, se pregunta.
      if (!pendiente && !VERBO_PAGO.test(texto)) {
        const cuanto = Number(intencion.importe);
        const deQuien = (intencion.persona || "").toString().trim();
        await preguntar(chatId, mensaje,
          `Veo ${Number.isFinite(cuanto) && cuanto > 0 ? eur(cuanto) : "un importe"}${deQuien ? ` de ${deQuien}` : ""}, pero no sé qué es. ¿Es un pago de la Peña o un gasto tuyo?`,
          { accion: "aviso_pago", persona: deQuien || null, importe: Number.isFinite(cuanto) ? cuanto : null, bote: intencion.bote || null }, enviarA);
        return responder(res, 200, { ok: true });
      }
      const persona = (intencion.persona || "").toString().trim();
      if (!persona) {
        await preguntar(chatId, mensaje, "¿Quién ha pagado? Dime tu nombre.", { importe: intencion.importe ?? null, bote: intencion.bote || null }, enviarA);
        return responder(res, 200, { ok: true });
      }
      const abiertosAviso = ((await leerEstado().catch(() => ({}))).botes || []).filter((b) => !b.cerrado);
      const bote = idBote(abiertosAviso, intencion.bote);
      const importe = intencion.importe === null || intencion.importe === undefined ? null : Number(intencion.importe);
      await enviarA(chatId, await apuntarAviso(chatId, persona, bote, Number.isFinite(importe) ? importe : null));
      return responder(res, 200, { ok: true });
    }

    if (intencion.accion === "crear_bote") {
      const nombre = (intencion.nombre_bote || "").toString().trim();
      const miembros = Array.isArray(intencion.miembros) ? intencion.miembros : [];
      const total = intencion.total === null || intencion.total === undefined ? "" : String(intencion.total);
      if (!nombre) {
        await preguntar(chatId, mensaje, "¿De qué es el bote? Dímelo y lo creo.", {}, enviarA);
        return responder(res, 200, { ok: true });
      }
      await enviarA(chatId, await crearBote(chatId, `${nombre} | ${total} | ${miembros.join(", ")}`));
      return responder(res, 200, { ok: true });
    }

    await enviarA(chatId, "No te he entendido. Escribe <b>ayuda</b> y te digo lo que sé hacer.");
    return responder(res, 200, { ok: true });
  } catch (e) {
    console.error(e);
    try {
      await enviarA(chatId, "Algo se ha roto por dentro. Prueba otra vez en un rato.");
    } catch {}
    return responder(res, 200, { ok: true });
  }
}
