import { leerFichero, respuesta } from "../lib/gh.js";

const PERMITIDAS = /^(index|cuota\/index|ingresos\/index|extractos\/index|botes\/index|gastos\/index|bote\/[a-z0-9-]{1,60}\/index)\.html$/;

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return respuesta(res, 405, { ok: false, error: "Solo GET" });

  let ruta = (req.query.ruta || "").toString().trim().replace(/^\/+|\/+$/g, "");
  if (!ruta || ruta === "index") ruta = "index.html";
  if (!ruta.endsWith(".html")) ruta += "/index.html";
  if (!PERMITIDAS.test(ruta)) return respuesta(res, 404, { ok: false, error: "Esa página no existe." });

  try {
    const fichero = await leerFichero(`web/${ruta}`);
    if (!fichero) return respuesta(res, 404, { ok: false, error: "Esa página todavía no está publicada." });
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=15, stale-while-revalidate=45");
    return res.status(200).send(fichero.texto);
  } catch (e) {
    console.error(e);
    return respuesta(res, 502, { ok: false, error: "No he podido cargar la página. Prueba en un minuto." });
  }
}
