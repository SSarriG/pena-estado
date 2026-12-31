import { leerFichero, escribirFichero, respuesta, resolverPersona, cargarAlias } from "../lib/gh.js";

async function leerCuerpo(req) {
  const trozos = [];
  for await (const t of req) trozos.push(t);
  try {
    return JSON.parse(Buffer.concat(trozos).toString("utf8") || "{}");
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  await cargarAlias();
  if (req.method !== "POST") return respuesta(res, 405, { ok: false, error: "Solo POST" });

  const cuerpo = await leerCuerpo(req);
  if (!cuerpo) return respuesta(res, 400, { ok: false, error: "No he entendido la petición." });

  const bote = (cuerpo.bote || "").toString().trim();
  const quien = (cuerpo.persona || "").toString().trim();
  const lista = Array.isArray(cuerpo.miembros) ? cuerpo.miembros : null;
  const accion = (cuerpo.accion || "").toString().trim().toLowerCase();
  const uno = (cuerpo.nombre || cuerpo.agregado || "").toString().trim();

  if (!bote) return respuesta(res, 400, { ok: false, error: "Dime de qué bote es la lista." });
  if (!quien) return respuesta(res, 400, { ok: false, error: "Escribe tu nombre para saber quién lo cambia." });
  if (!lista && !(uno && (accion === "anadir" || accion === "quitar"))) {
    return respuesta(res, 400, { ok: false, error: "Falta a quién añadir o quitar, o la lista entera." });
  }

  const configF = await leerFichero("config.json");
  const canonicos = configF ? JSON.parse(configF.texto).miembros || [] : [];
  let miembros = [...new Set(
    (lista || []).map((m) => m.toString().trim()).filter(Boolean).map((m) => resolverPersona(canonicos, m) || m)
  )];

  try {
    const fichaF = await leerFichero(`botes/${bote}.json`);
    if (!fichaF) return respuesta(res, 404, { ok: false, error: "Ese bote no existe." });
    const ficha = JSON.parse(fichaF.texto);
    if (ficha.cerrado) return respuesta(res, 409, { ok: false, error: "Ese bote está cerrado; no se toca." });

    const antes = (ficha.miembros || []).map((m) => m.toString().trim());
    if (uno) {
      const canonico = resolverPersona(canonicos.concat(antes), uno) || uno;
      miembros = accion === "quitar" ? antes.filter((m) => m !== canonico) : [...new Set([...antes, canonico])];
    }
    ficha.miembros = miembros;
    // Cuánto paga cada uno: el motor entiende «doble» y «mitad». Quien sale del bote pierde el suyo.
    const paga = {};
    const pedida = cuerpo.paga && typeof cuerpo.paga === "object" ? cuerpo.paga : ficha.paga || {};
    for (const [n, v] of Object.entries(pedida)) {
      const m = resolverPersona(miembros, n);
      if (!m) continue;
      if (v === "doble" || v === "mitad") {
        paga[m] = v;
        continue;
      }
      // Un número es el peso de esa persona en el reparto (2 = doble, 0.5 = mitad, 3.7 = lo que sea).
      const peso = typeof v === "number" ? v : Number(String(v ?? "").replace(",", "."));
      if (Number.isFinite(peso) && peso > 0) paga[m] = peso;
    }
    ficha.paga = paga;
    ficha.historial = [...(ficha.historial || []), { fecha: new Date().toISOString().slice(0, 10), quien, que: uno ? accion : "lista", detalle: uno || "" }];

    await escribirFichero(
      `botes/${bote}.json`,
      JSON.stringify(ficha, null, 2) + "\n",
      `Quién entra en el bote ${ficha.nombre || bote} (${quien})`,
      fichaF.sha
    );

    const entran = miembros.filter((m) => !antes.includes(m));
    const salen = antes.filter((m) => !miembros.includes(m));
    const partes = [];
    if (entran.length) partes.push(`entran ${entran.join(", ")}`);
    if (salen.length) partes.push(`salen ${salen.join(", ")}`);

    return respuesta(res, 200, {
      ok: true,
      miembros,
      mensaje: partes.length ? `Lista cambiada: ${partes.join("; ")}.` : "La lista estaba ya así.",
    });
  } catch (e) {
    console.error(e);
    return respuesta(res, 500, { ok: false, error: "No he podido cambiar la lista. Inténtalo en un rato." });
  }
}
