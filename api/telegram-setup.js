import { respuesta } from "../lib/gh.js";
import { configTelegram, guardarConfigTelegram } from "../lib/telegram.js";
import { entender, hayModelo, ultimoError } from "../lib/entender.js";

const CLAVE = "k7q2mzp4vhnr8tsxw3jyd9be";
const API = "https://api.telegram.org";

export default async function handler(req, res) {
  const cuerpo = req.body && typeof req.body === "object" ? req.body : {};
  const recibida = String(cuerpo.clave || (req.query && req.query.clave) || req.headers["x-pena-clave"] || "");
  if (recibida !== CLAVE) {
    return respuesta(res, 401, { ok: false, error: "No", largo: recibida.length, recibida });
  }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return respuesta(res, 500, { ok: false, error: "Falta TELEGRAM_BOT_TOKEN en el entorno." });

  try {
    const me = await (await fetch(`${API}/bot${token}/getMe`)).json();
    const cfg = (await configTelegram()) || {};

    const activar = cuerpo.activar || req.query.activar;
    if (String(activar) === "1" || activar === true) {
      const chatId = (cuerpo.chat || req.query.chat || cfg.chat_id || "").toString().trim();
      if (!chatId) return respuesta(res, 400, { ok: false, error: "Falta el chat." });
      const secreto = process.env.TELEGRAM_SECRET || (globalThis.crypto && globalThis.crypto.randomUUID ? globalThis.crypto.randomUUID().replace(/-/g, "") : "pena" + Date.now().toString(36));
      const url = `https://pena-estado.vercel.app/api/telegram`;
      const r = await (await fetch(`${API}/bot${token}/setWebhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, secret_token: secreto, allowed_updates: ["message", "edited_message"] }),
      })).json();
      await guardarConfigTelegram({ ...cfg, chat_id: chatId, secreto, webhook: url, activado: new Date().toISOString() });
      const info = await (await fetch(`${API}/bot${token}/getWebhookInfo`)).json();
      return respuesta(res, 200, { ok: r.ok === true, telegram: r, webhook: info.result, chat_id: chatId });
    }

    const upd = await (await fetch(`${API}/bot${token}/getUpdates?limit=20`)).json();
    const chats = [];
    for (const u of upd.result || []) {
      const m = u.message || u.edited_message || u.my_chat_member || u.channel_post;
      const c = m && m.chat;
      if (c && !chats.some((x) => String(x.id) === String(c.id))) {
        chats.push({ id: c.id, tipo: c.type, titulo: c.title || [c.first_name, c.last_name].filter(Boolean).join(" ") });
      }
    }
    const frase = (cuerpo.probar || req.query.probar || "").toString().trim();
    const prueba = frase ? await entender(frase) : null;
    const webhook = await (await fetch(`${API}/bot${token}/getWebhookInfo`)).json();
    return respuesta(res, 200, {
      ok: true,
      bot: me.result && me.result.username,
      getme_ok: me.ok,
      getme_error: me.description || null,
      updates_ok: upd.ok,
      updates_error: upd.description || null,
      n_updates: (upd.result || []).length,
      webhook_url: (webhook.result && webhook.result.url) || "",
      webhook_pending: (webhook.result && webhook.result.pending_update_count) || 0,
      chats,
      modelo_configurado: hayModelo(),
      clave_largo: (process.env.GROQ_API_KEY || "").length,
      clave_forma: /^gsk_[A-Za-z0-9]{20,}$/.test(process.env.GROQ_API_KEY || ""),
      modelos: await (async () => {
        try {
          const r = await fetch("https://api.groq.com/openai/v1/models", {
            headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY || ""}` },
          });
          const d = await r.json();
          return (d.data || []).map((m) => m.id);
        } catch {
          return [];
        }
      })(),
      prueba: frase ? { frase, salida: prueba, error: ultimoError } : null,
      config: cfg,
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: String(e.message || e) });
  }
}
