import { leerFichero, respuesta } from "../lib/gh.js";

let ultimo = null;

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return respuesta(res, 405, { ok: false, error: "Solo GET" });
  }
  try {
    const fichero = await leerFichero("estado.json");
    if (!fichero) return respuesta(res, 404, { ok: false, error: "Todavía no hay estado generado." });
    ultimo = fichero.texto;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    return res.status(200).send(fichero.texto);
  } catch (e) {
    console.error(e);
    if (ultimo) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "public, s-maxage=30");
      return res.status(200).send(ultimo);
    }
    return respuesta(res, 502, { ok: false, error: "No he podido leer el estado ahora mismo. Prueba en un minuto." });
  }
}
