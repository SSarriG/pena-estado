import { leerFichero, escribirFichero, hoyIso } from "./gh.js";

/** Contexto por bote y por mes de cuota: apuntes en markdown que el bot lee y escribe. */
const CARPETA = "contexto";

export const rutaBote = (id) => `${CARPETA}/botes/${id}.md`;
export const rutaCuota = (mes) => `${CARPETA}/cuotas/${mes}.md`;

function titulo(tipo, clave, nombre) {
  return tipo === "bote" ? `# Contexto · ${nombre || clave}` : `# Contexto · cuota de ${clave}`;
}

/** Devuelve el texto del contexto (sin la cabecera) o "" si no hay. */
export async function leerContexto(tipo, clave, nombre) {
  const ruta = tipo === "bote" ? rutaBote(clave) : rutaCuota(clave);
  const f = await leerFichero(ruta).catch(() => null);
  if (!f) return "";
  return (f.texto || "").replace(/^#.*$/m, "").trim();
}

/** Últimos apuntes, para enseñarlos en un resumen. */
export async function ultimosApuntes(tipo, clave, nombre, cuantos = 3) {
  const texto = await leerContexto(tipo, clave, nombre);
  const lineas = texto.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- "));
  return lineas.slice(-cuantos).map((l) => l.replace(/^- /, ""));
}

/** Apunta un hecho con quién lo dijo y cuándo. Devuelve false si no había nada que apuntar. */
export async function apuntarContexto(tipo, clave, nombre, nota, quien) {
  const limpia = (nota || "").toString().replace(/\s+/g, " ").trim().slice(0, 240);
  if (!limpia) return false;
  const ruta = tipo === "bote" ? rutaBote(clave) : rutaCuota(clave);
  const f = await leerFichero(ruta).catch(() => null);
  const cuerpo = f ? (f.texto || "").trimEnd() : titulo(tipo, clave, nombre);
  // Si lo último apuntado es lo mismo, no lo repito.
  const ultima = cuerpo.split("\n").filter((l) => l.startsWith("- ")).pop() || "";
  if (ultima.endsWith(`: ${limpia}`)) return false;
  const linea = `- ${hoyIso()} · ${(quien || "alguien").toString().trim()}: ${limpia}`;
  const nuevo = `${cuerpo}\n${linea}\n`;
  await escribirFichero(ruta, nuevo, `Contexto de ${tipo === "bote" ? nombre || clave : `la cuota de ${clave}`}: ${limpia}`, f ? f.sha : undefined);
  return true;
}

/** Todo el contexto de los botes abiertos y del mes, para que el modelo entienda de qué se habla. */
export async function contextoParaElModelo(botes, mes) {
  const salida = {};
  for (const b of (botes || []).slice(0, 12)) {
    const t = await leerContexto("bote", b.id, b.nombre).catch(() => "");
    if (t) salida[b.nombre] = t.slice(0, 600);
  }
  if (mes) {
    const t = await leerContexto("cuota", mes, mes).catch(() => "");
    if (t) salida[`cuota ${mes}`] = t.slice(0, 600);
  }
  return salida;
}
