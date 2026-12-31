import { leerFichero, escribirFichero } from "./gh.js";

const API = "https://api.telegram.org";
const RUTA_CONFIG = "datos/telegram.json";
let cache = { datos: null, ts: 0 };

export function hayToken() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN);
}

function token() {
  const t = process.env.TELEGRAM_BOT_TOKEN;
  if (!t) throw new Error("Falta TELEGRAM_BOT_TOKEN en el entorno");
  return t;
}

export async function configTelegram() {
  if (cache.datos && Date.now() - cache.ts < 60000) return cache.datos;
  let datos = null;
  try {
    const f = await leerFichero(RUTA_CONFIG);
    if (f) datos = JSON.parse(f.texto);
  } catch (e) {
    console.error("No he podido leer la configuración de Telegram:", e.message);
  }
  cache = { datos, ts: Date.now() };
  return datos;
}

export async function guardarConfigTelegram(datos) {
  const f = await leerFichero(RUTA_CONFIG);
  await escribirFichero(RUTA_CONFIG, JSON.stringify(datos, null, 2) + "\n", "Configuración del bot de Telegram", f ? f.sha : undefined);
  cache = { datos, ts: Date.now() };
}

export async function chatsPermitidos() {
  const env = (process.env.TELEGRAM_CHAT_ID || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (env.length) return env;
  const cfg = await configTelegram();
  if (cfg && cfg.chat_id) return [String(cfg.chat_id)];
  return [];
}

export async function chatPermitido(chatId) {
  const ids = await chatsPermitidos();
  return ids.length > 0 && ids.includes(String(chatId));
}

export async function enviar(chatId, texto, opciones = {}) {
  const res = await fetch(`${API}/bot${token()}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: texto,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...opciones,
    }),
  });
  const datos = await res.json().catch(() => ({}));
  if (!res.ok || datos.ok === false) {
    throw new Error(`Telegram ${res.status}: ${(datos.description || "").slice(0, 200)}`);
  }
  return datos;
}

/** Aviso al grupo de la Peña. Si no hay token o chat configurado, no hace nada. */
export async function avisarGrupo(texto) {
  // Interruptor para pruebas: con SILENCIO_TELEGRAM=1 no se manda nada al grupo.
  if (process.env.SILENCIO_TELEGRAM === "1") {
    console.log("Aviso al grupo silenciado (SILENCIO_TELEGRAM=1):", String(texto).slice(0, 120));
    return false;
  }
  const ids = await chatsPermitidos();
  if (!hayToken() || ids.length === 0) return false;
  try {
    await enviar(ids[0], texto);
    return true;
  } catch (e) {
    console.error("No he podido avisar al grupo:", e.message);
    return false;
  }
}

export async function descargarFichero(fileId) {
  const info = await fetch(`${API}/bot${token()}/getFile?file_id=${encodeURIComponent(fileId)}`);
  const datos = await info.json();
  if (!datos.ok) throw new Error(`getFile: ${datos.description || info.status}`);
  const ruta = datos.result.file_path;
  const bin = await fetch(`${API}/file/bot${token()}/${ruta}`);
  if (!bin.ok) throw new Error(`descarga: ${bin.status}`);
  const buffer = Buffer.from(await bin.arrayBuffer());
  return { buffer, ruta };
}

const RUTA_CONTEXTO = "datos/telegram_contexto.json";
const CADUCA_MS = 15 * 60 * 1000;

async function leerTodoContexto() {
  try {
    const f = await leerFichero(RUTA_CONTEXTO);
    return f ? { datos: JSON.parse(f.texto), sha: f.sha } : { datos: {}, sha: null };
  } catch {
    return { datos: {}, sha: null };
  }
}

export async function leerContexto(chatId) {
  const { datos } = await leerTodoContexto();
  const mio = datos[String(chatId)];
  if (!mio || !mio.ts || Date.now() - mio.ts > CADUCA_MS) return null;
  return mio;
}

export async function guardarContexto(chatId, contexto) {
  const { datos, sha } = await leerTodoContexto();
  const ahora = Date.now();
  const limpio = {};
  for (const [k, v] of Object.entries(datos)) {
    if (v && v.ts && ahora - v.ts <= CADUCA_MS) limpio[k] = v;
  }
  limpio[String(chatId)] = { ...contexto, ts: ahora };
  await escribirFichero(RUTA_CONTEXTO, JSON.stringify(limpio, null, 2) + "\n", "Contexto del bot de Telegram", sha || undefined);
}

export async function borrarContexto(chatId) {
  const { datos, sha } = await leerTodoContexto();
  if (!datos[String(chatId)]) return;
  delete datos[String(chatId)];
  await escribirFichero(RUTA_CONTEXTO, JSON.stringify(datos, null, 2) + "\n", "Contexto del bot de Telegram", sha || undefined);
}
