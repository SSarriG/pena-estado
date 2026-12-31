import { leerFichero, respuesta } from "../lib/gh.js";
import { estadoVivo } from "../lib/vivo.js";

let ultimo = null;
let cacheVivo = { cuerpo: null, ts: 0 };
const VIVO_MS = 4000;

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return respuesta(res, 405, { ok: false, error: "Solo GET" });
  }
  try {
    const fichero = await leerFichero("estado.json");
    if (!fichero) return respuesta(res, 404, { ok: false, error: "Todavía no hay estado generado." });
    ultimo = fichero.texto;

    // Camino rápido: recalcular con los ficheros tal como están ahora mismo.
    let cuerpo = fichero.texto;
    if (!cacheVivo.cuerpo || Date.now() - cacheVivo.ts > VIVO_MS) {
      let base = null;
      try {
        base = JSON.parse(fichero.texto);
      } catch {}
      const vivo = base ? await estadoVivo(base) : null;
      if (vivo) {
        cuerpo = JSON.stringify(vivo);
        cacheVivo = { cuerpo, ts: Date.now() };
      }
    } else {
      cuerpo = cacheVivo.cuerpo;
    }

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=5, stale-while-revalidate=20");
    return res.status(200).send(cuerpo);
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
// despliegue forzado 15:07
