import { leerFichero, leerBinario, respuesta } from "../lib/gh.js";

const PERMITIDAS = /^(index|cuota\/index|ingresos\/index|extractos\/index|botes\/index|gastos\/index|bote\/[a-z0-9-]{1,60}\/index)\.html$/;

// Ficheros de la app (iconos, manifiesto y service worker), tal como están en web/app/ del repo privado.
const APP = {
  "sw.js": "application/javascript; charset=utf-8",
  "manifest.webmanifest": "application/manifest+json; charset=utf-8",
  "sin-red.html": "text/html; charset=utf-8",
  "apple-touch-icon.png": "image/png",
  "icono-192.png": "image/png",
  "icono-512.png": "image/png",
  "icono-maskable-512.png": "image/png",
};

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return respuesta(res, 405, { ok: false, error: "Solo GET" });

  let ruta = (req.query.ruta || "").toString().trim().replace(/^\/+|\/+$/g, "");

  // La app: se sirve desde web/app/ tal cual, sin copiarla a ningún sitio.
  const app = ruta.replace(/^app\//, "");
  if (Object.prototype.hasOwnProperty.call(APP, app)) {
    try {
      const fichero = await leerBinario(`web/app/${app}`);
      if (!fichero) return respuesta(res, 404, { ok: false, error: "Ese fichero no existe." });
      res.setHeader("Content-Type", APP[app]);
      res.setHeader(
        "Cache-Control",
        app === "sw.js" ? "no-cache, max-age=0, must-revalidate" : "public, s-maxage=300, stale-while-revalidate=600"
      );
      return res.status(200).send(fichero.buffer);
    } catch (e) {
      console.error(e);
      return respuesta(res, 502, { ok: false, error: "No he podido cargar el fichero. Prueba en un minuto." });
    }
  }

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
