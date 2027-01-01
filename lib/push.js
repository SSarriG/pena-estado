import crypto from "node:crypto";
import { leerFichero, escribirFichero, normalizar, hoyIso } from "./gh.js";

/**
 * Notificaciones push de la app (Web Push, sin dependencias).
 * Las suscripciones y las preferencias viven en datos/push.json del repo privado.
 * Las claves VAPID (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT) van en Vercel, nunca en el repo.
 */

const RUTA = "datos/push.json";

const VACIO = { suscripciones: [], preferencias: {}, enviado: {} };

const PREFERENCIAS_POR_DEFECTO = { bote: true, pago: true, recordatorio: true, recordatorio_dias: 7 };

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const deB64u = (txt) => Buffer.from(txt || "", "base64url");

export function hayClaves() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

export function clavePublica() {
  return process.env.VAPID_PUBLIC_KEY || null;
}

function sujeto() {
  return process.env.VAPID_SUBJECT || "mailto:tesoreria@pena-estado.vercel.app";
}

/** Lee datos/push.json (o el objeto vacío). Devuelve también el sha para escribir. */
export async function leerPush() {
  let f;
  try {
    f = await leerFichero(RUTA);
  } catch (e) {
    // Si GitHub no contesta no se inventan valores: hacia arriba, para no decir «todo encendido» sin saberlo.
    const error = new Error(`No he podido leer los avisos (${e.message}).`);
    error.codigo = 502;
    throw error;
  }
  if (!f) return { datos: JSON.parse(JSON.stringify(VACIO)), sha: null };
  try {
    const datos = JSON.parse(f.texto || "{}");
    return {
      datos: {
        suscripciones: Array.isArray(datos.suscripciones) ? datos.suscripciones : [],
        preferencias: datos.preferencias && typeof datos.preferencias === "object" ? datos.preferencias : {},
        enviado: datos.enviado && typeof datos.enviado === "object" ? datos.enviado : {},
      },
      sha: f.sha,
    };
  } catch {
    return { datos: JSON.parse(JSON.stringify(VACIO)), sha: f.sha };
  }
}

export async function guardarPush(datos, mensaje, sha) {
  await escribirFichero(RUTA, JSON.stringify(datos, null, 2) + "\n", mensaje, sha || undefined);
}

/** Las preferencias de una persona, con lo que falte puesto por defecto. */
export function preferenciasDe(datos, persona) {
  const clave = normalizar(persona);
  const p = (datos.preferencias && datos.preferencias[clave]) || {};
  const dias = Number(p.recordatorio_dias);
  return {
    bote: p.bote !== false,
    pago: p.pago !== false,
    recordatorio: p.recordatorio !== false,
    recordatorio_dias: Number.isFinite(dias) && dias >= 1 && dias <= 30 ? Math.round(dias) : PREFERENCIAS_POR_DEFECTO.recordatorio_dias,
  };
}

export function dispositivosDe(datos, persona) {
  const clave = normalizar(persona);
  return (datos.suscripciones || []).filter((s) => normalizar(s.persona) === clave);
}

/** Guarda (o actualiza) la suscripción de un dispositivo. */
export async function suscribir(persona, suscripcion, navegador) {
  const endpoint = (suscripcion && suscripcion.endpoint) || "";
  const keys = (suscripcion && suscripcion.keys) || {};
  if (!endpoint || !keys.p256dh || !keys.auth) throw new Error("La suscripción viene incompleta.");
  if (!/^https:\/\//.test(endpoint)) throw new Error("El endpoint de la suscripción no es válido.");

  const { datos, sha } = await leerPush();
  const limpia = {
    persona: (persona || "").toString().trim(),
    endpoint,
    keys: { p256dh: keys.p256dh.toString(), auth: keys.auth.toString() },
    navegador: (navegador || "").toString().slice(0, 80),
    creado: new Date().toISOString(),
  };
  if (!limpia.persona) throw new Error("Falta la persona de la suscripción.");

  const antes = datos.suscripciones.findIndex((s) => s.endpoint === endpoint);
  if (antes >= 0) datos.suscripciones[antes] = { ...datos.suscripciones[antes], ...limpia };
  else datos.suscripciones.push(limpia);

  await guardarPush(datos, `Push: suscripción de ${limpia.persona}`, sha);
  return { dispositivos: dispositivosDe(datos, limpia.persona).length };
}

/** Quita un dispositivo (por endpoint) o todos los de una persona. */
export async function darDeBaja(persona, endpoint) {
  const { datos, sha } = await leerPush();
  const clave = normalizar(persona);
  const antes = datos.suscripciones.length;
  datos.suscripciones = datos.suscripciones.filter((s) => {
    if (endpoint) return s.endpoint !== endpoint;
    return normalizar(s.persona) !== clave;
  });
  if (datos.suscripciones.length !== antes) await guardarPush(datos, `Push: baja de ${persona || endpoint}`, sha);
  return { quitados: antes - datos.suscripciones.length };
}

export async function guardarPreferencias(persona, prefs) {
  const { datos, sha } = await leerPush();
  const clave = normalizar(persona);
  if (!clave) throw new Error("Falta la persona de las preferencias.");
  const actuales = preferenciasDe(datos, persona);
  const nuevas = { ...actuales };
  if (prefs && typeof prefs === "object") {
    for (const campo of ["bote", "pago", "recordatorio"]) {
      if (prefs[campo] !== undefined) nuevas[campo] = Boolean(prefs[campo]);
    }
    const dias = Number(prefs.recordatorio_dias);
    if (Number.isFinite(dias)) nuevas.recordatorio_dias = Math.min(30, Math.max(1, Math.round(dias)));
  }
  datos.preferencias = datos.preferencias || {};
  datos.preferencias[clave] = nuevas;
  await guardarPush(datos, `Push: preferencias de ${persona}`, sha);
  return nuevas;
}

// --- Criptografía del envío -------------------------------------------------

function hkdf(ikm, salt, info, largo) {
  const prk = crypto.createHmac("sha256", salt).update(ikm).digest();
  const okm = crypto.createHmac("sha256", prk).update(Buffer.concat([info, Buffer.from([1])])).digest();
  return okm.subarray(0, largo);
}

/** Cifra el aviso según RFC 8291 (aes128gcm). */
export function cifrar(texto, p256dh, auth) {
  const claveUsuario = deB64u(p256dh);
  const secretoAuth = deB64u(auth);
  const efimera = crypto.createECDH("prime256v1");
  efimera.generateKeys();
  const publicaEfimera = efimera.getPublicKey();
  const compartido = efimera.computeSecret(claveUsuario);

  const prk = hkdf(
    compartido,
    secretoAuth,
    Buffer.concat([Buffer.from("WebPush: info\0"), claveUsuario, publicaEfimera]),
    32
  );
  const salt = crypto.randomBytes(16);
  const cek = hkdf(prk, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(prk, salt, Buffer.from("Content-Encoding: nonce\0"), 12);

  // RFC 8188: el último registro acaba en el byte 0x02 (delimitador de relleno). Sin él el
  // servidor de push acepta el envío, pero el móvil lo tira sin enseñar nada.
  const claro = Buffer.concat([Buffer.from(texto, "utf8"), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const cuerpo = Buffer.concat([cipher.update(claro), cipher.final(), cipher.getAuthTag()]);

  const cabecera = Buffer.alloc(16 + 4 + 1 + 65);
  salt.copy(cabecera, 0);
  cabecera.writeUInt32BE(4096, 16);
  cabecera.writeUInt8(65, 20);
  publicaEfimera.copy(cabecera, 21);
  return Buffer.concat([cabecera, cuerpo]);
}

/**
 * Se cifra un aviso de mentira y se descifra como lo haría el móvil, para comprobar que el
 * paquete sale bien formado sin mandar nada a nadie. Devuelve true si el móvil lo leería.
 */
export function revisarCifrado() {
  const par = crypto.createECDH("prime256v1");
  par.generateKeys();
  const auth = crypto.randomBytes(16);
  const aviso = JSON.stringify({ titulo: "La Peña", cuerpo: "comprobación" });
  const paquete = cifrar(aviso, b64u(par.getPublicKey()), b64u(auth));
  const salt = paquete.subarray(0, 16);
  const idlen = paquete.readUInt8(20);
  const efimera = paquete.subarray(21, 21 + idlen);
  const cuerpo = paquete.subarray(21 + idlen);
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.setPrivateKey(par.getPrivateKey());
  const prk = hkdf(ecdh.computeSecret(efimera), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), efimera]), 32);
  const cek = hkdf(prk, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(prk, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(cuerpo.subarray(cuerpo.length - 16));
  const claro = Buffer.concat([d.update(cuerpo.subarray(0, cuerpo.length - 16)), d.final()]);
  let i = claro.length - 1;
  while (i >= 0 && claro[i] === 0) i--;
  if (i < 0 || claro[i] !== 0x02) return false;
  return claro.subarray(0, i).toString("utf8") === aviso;
}

/** JWT firmado para el servidor de push (VAPID, ES256). */
export function jwtVapid(endpoint) {
  const publica = deB64u(process.env.VAPID_PUBLIC_KEY || "");
  const privada = deB64u(process.env.VAPID_PRIVATE_KEY || "");
  if (publica.length !== 65 || privada.length !== 32) throw new Error("Las claves VAPID no están bien puestas.");
  const x = b64u(publica.subarray(1, 33));
  const y = b64u(publica.subarray(33, 65));
  const clave = crypto.createPrivateKey({ key: { kty: "EC", crv: "P-256", x, y, d: b64u(privada) }, format: "jwk" });

  const cabecera = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const cuerpo = b64u(
    JSON.stringify({
      aud: new URL(endpoint).origin,
      exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
      sub: sujeto(),
    })
  );
  const firma = crypto.sign("sha256", Buffer.from(`${cabecera}.${cuerpo}`), { key: clave, dsaEncoding: "ieee-p1363" });
  return `${cabecera}.${cuerpo}.${b64u(firma)}`;
}

/** Manda un aviso a un dispositivo. Devuelve "ok", "caducado" (410/404) o "error". */
export async function enviarA(dispositivo, aviso) {
  if (!hayClaves()) return "sin_claves";
  const cuerpo = JSON.stringify(aviso);
  const cifrado = cifrar(cuerpo, dispositivo.keys.p256dh, dispositivo.keys.auth);
  const jwt = jwtVapid(dispositivo.endpoint);
  const r = await fetch(dispositivo.endpoint, {
    method: "POST",
    headers: {
      TTL: "86400",
      Urgency: aviso.urgencia || "normal",
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      Authorization: `vapid t=${jwt}, k=${process.env.VAPID_PUBLIC_KEY}`,
    },
    body: cifrado,
  });
  if (r.ok) return "ok";
  if (r.status === 404 || r.status === 410) return "caducado";
  console.error("Push:", r.status, (await r.text()).slice(0, 200));
  return "error";
}

/**
 * Manda un aviso a una persona, si lo tiene encendido. Limpia los dispositivos caducados.
 * tipo: "bote" | "pago" | "recordatorio".
 */
export async function avisar(tipo, persona, aviso) {
  if (!persona || !hayClaves()) return { enviados: 0, motivo: "sin_datos" };
  const { datos, sha } = await leerPush();
  const prefs = preferenciasDe(datos, persona);
  if (!prefs[tipo]) return { enviados: 0, motivo: "apagado" };

  const dispositivos = dispositivosDe(datos, persona);
  if (!dispositivos.length) return { enviados: 0, motivo: "sin_dispositivo" };

  let enviados = 0;
  const caducados = [];
  for (const d of dispositivos) {
    let resultado = "error";
    try {
      resultado = await enviarA(d, aviso);
    } catch (e) {
      console.error("Push:", e.message);
    }
    if (resultado === "ok") enviados++;
    if (resultado === "caducado") caducados.push(d.endpoint);
  }

  datos.enviado = datos.enviado || {};
  datos.enviado[`${tipo}:${normalizar(persona)}`] = new Date().toISOString();
  if (caducados.length) datos.suscripciones = datos.suscripciones.filter((s) => !caducados.includes(s.endpoint));
  if (enviados || caducados.length) {
    await guardarPush(datos, `Push: ${tipo} a ${persona}`, sha).catch(() => {});
  }
  return { enviados, caducados: caducados.length };
}

/** ¿Se le mandó ya este tipo de aviso por este motivo? (para no repetir). */
export function yaAvisado(datos, tipo, persona, motivo) {
  const clave = `ya:${tipo}:${normalizar(persona)}:${motivo}`;
  return Boolean(datos.enviado && datos.enviado[clave]);
}

export async function marcarAvisado(tipo, persona, motivo, sha, datos) {
  datos.enviado = datos.enviado || {};
  datos.enviado[`ya:${tipo}:${normalizar(persona)}:${motivo}`] = hoyIso();
  await guardarPush(datos, `Push: ${tipo} a ${persona} (${motivo})`, sha).catch(() => {});
}
