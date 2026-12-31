import { respuesta } from "../lib/gh.js";
import { configTelegram } from "../lib/telegram.js";
import { entender, hayModelo, ultimoError } from "../lib/entender.js";

export default async function handler(req, res) {
  const cfg = (await configTelegram()) || {};
  const secreto = process.env.TELEGRAM_SECRET || cfg.secreto || "";
  if (!secreto || req.headers["x-telegram-bot-api-secret-token"] !== secreto) {
    return respuesta(res, 401, { ok: false, error: "No" });
  }
  const texto = ((req.body && req.body.texto) || req.query.texto || "").toString();
  if (!texto) return respuesta(res, 400, { ok: false, error: "Falta texto" });
  const contexto = req.body && req.body.contexto ? req.body.contexto : {};
  const salida = await entender(texto, contexto);
  return respuesta(res, 200, { ok: true, modelo: hayModelo(), salida, error: ultimoError });
}
