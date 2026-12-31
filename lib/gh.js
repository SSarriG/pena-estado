const API = "https://api.github.com";
const REPO = process.env.GH_REPO || "SSarriG/tesoreria-pena";
const RAMA = process.env.GH_RAMA || "main";

function token() {
  const t = process.env.GH_TOKEN;
  if (!t) throw new Error("Falta GH_TOKEN en el entorno");
  return t;
}

async function ghFetch(path, init = {}) {
  const res = await fetch(`${API}/repos/${REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pena-estado",
      ...(init.headers || {}),
    },
  });
  return res;
}

export async function leerFichero(ruta) {
  const res = await ghFetch(`/contents/${ruta}?ref=${RAMA}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${res.status} leyendo ${ruta}`);
  const datos = await res.json();
  return { sha: datos.sha, texto: Buffer.from(datos.content, "base64").toString("utf8") };
}

export async function escribirFichero(ruta, texto, mensaje, sha) {
  const cuerpo = { message: mensaje, content: Buffer.from(texto, "utf8").toString("base64"), branch: RAMA };
  if (sha) cuerpo.sha = sha;
  const res = await ghFetch(`/contents/${ruta}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} escribiendo ${ruta}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

export async function leerBinario(ruta) {
  const res = await ghFetch(`/contents/${ruta}?ref=${RAMA}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${res.status} leyendo ${ruta}`);
  const datos = await res.json();
  return { sha: datos.sha, buffer: Buffer.from(datos.content || "", "base64") };
}

export async function escribirBinario(ruta, buffer, mensaje) {
  const res = await ghFetch(`/contents/${ruta}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: mensaje, content: buffer.toString("base64"), branch: RAMA }),
  });
  if (res.status === 422) return { yaExistia: true };
  if (!res.ok) throw new Error(`GitHub ${res.status} escribiendo ${ruta}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

export function analizarCsv(texto) {
  const filas = [];
  let campo = "";
  let fila = [];
  let entreComillas = false;
  const t = (texto || "").replace(/\r\n/g, "\n");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (entreComillas) {
      if (c === '"' && t[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') entreComillas = false;
      else campo += c;
    } else if (c === '"') entreComillas = true;
    else if (c === ",") { fila.push(campo); campo = ""; }
    else if (c === "\n") { fila.push(campo); filas.push(fila); fila = []; campo = ""; }
    else campo += c;
  }
  if (campo !== "" || fila.length) { fila.push(campo); filas.push(fila); }
  return filas.filter((f) => f.length && f.some((v) => v !== ""));
}

export function escribirCsv(cabecera, filas) {
  const esc = (v) => {
    const s = (v ?? "").toString();
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cabecera.map(esc).join(","), ...filas.map((f) => f.map(esc).join(","))].join("\n") + "\n";
}

export function normalizar(s) {
  return (s || "")
    .toString()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function hoyIso() {
  return new Date().toISOString().slice(0, 10);
}

export function respuesta(res, codigo, datos) {
  res.status(codigo).setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(datos));
}

/** Nombre que se puede enseñar: nombre y la inicial del apellido. */
export function nombrePublico(nombre) {
  const partes = (nombre || "").toString().trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return "";
  if (partes.length === 1) return partes[0];
  return `${partes[0]} ${partes[partes.length - 1][0].toUpperCase()}.`;
}

function trozos(texto) {
  return normalizar(texto).split(/[\s.]+/).filter(Boolean);
}

/** Acepta el nombre completo, el público ("Alba A.") o solo el nombre ("Alba"). */
const INVITADO = /\((invitado|invitada)\)$/;

// Alias de los miembros: el mote y el nombre real son la misma persona (p. ej. «Clemente» = «Raúl»).
// Se cargan de config.json («alias») una vez por proceso y los usa resolverPersona.
let ALIAS = {};
let aliasCargado = 0;

export async function cargarAlias() {
  if (Date.now() - aliasCargado < 60_000) return ALIAS;
  try {
    const f = await leerFichero("config.json");
    const cfg = f ? JSON.parse(f.texto) : {};
    const mapa = cfg.alias && typeof cfg.alias === "object" ? cfg.alias : {};
    const nuevo = {};
    for (const [mote, real] of Object.entries(mapa)) {
      if (mote && real) nuevo[normalizar(mote)] = real.toString().trim();
    }
    ALIAS = nuevo;
    aliasCargado = Date.now();
  } catch {
    // Sin alias se sigue funcionando: solo no se unifican los motes.
  }
  return ALIAS;
}

/** El nombre canónico de alguien: si lo que llega es un mote, devuelve el nombre real. */
export function canonico(entrada) {
  if (entrada === null || entrada === undefined) return "";
  const clave = normalizar(entrada);
  return ALIAS[clave] || entrada.toString().trim();
}

export function resolverPersona(lista, entrada) {
  const nombres = (lista || []).filter((n) => n !== null && n !== undefined && n.toString().trim() !== "");
  const canon = (n) => canonico(n);
  const objetivo = normalizar(canon(entrada));
  if (!nombres.length || !objetivo) return null;

  // El nombre exacto gana siempre, aunque haya otro que empiece igual.
  const exacto = nombres.find((n) => normalizar(canon(n)) === objetivo);
  if (exacto !== undefined) return exacto;

  // Un invitado solo casa entero: ni «Juan» es «Juan (invitado)», ni «Lucía García (invitado)» es «Lucía (invitado)».
  if (INVITADO.test(objetivo)) return null;

  const t = trozos(canon(entrada));
  if (!t.length) return null;
  const candidatos = nombres.filter((nombre) => {
    if (INVITADO.test(normalizar(canon(nombre)))) return false;
    const c = trozos(canon(nombre));
    if (!c.length) return false;
    if (t.length === 1) return c[0] === t[0];
    return c[0] === t[0] && c[c.length - 1].startsWith(t[t.length - 1]);
  });
  const unicos = [...new Set(candidatos)];
  return unicos.length === 1 ? unicos[0] : null;
}

export async function listarCarpeta(ruta) {
  const res = await ghFetch(`/contents/${ruta}?ref=${RAMA}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub ${res.status} listando ${ruta}`);
  const datos = await res.json();
  return Array.isArray(datos) ? datos.map((x) => x.name) : [];
}
