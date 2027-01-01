// Comprueba el cifrado de los avisos como lo haría un móvil de verdad: descifra y exige
// el delimitador de relleno del RFC 8188. Si esto falla, el aviso no se enseña nunca.
import crypto from "node:crypto";
import { cifrar } from "../lib/push.js";

const b64u = (b) => Buffer.from(b).toString("base64url");
const deB64u = (t) => Buffer.from(t || "", "base64url");
const hkdf = (ikm, salt, info, largo) => {
  const prk = crypto.createHmac("sha256", salt).update(ikm).digest();
  return crypto.createHmac("sha256", prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, largo);
};

function descifrar(paquete, privada, auth) {
  const salt = paquete.subarray(0, 16);
  const idlen = paquete.readUInt8(20);
  const efimera = paquete.subarray(21, 21 + idlen);
  const cuerpo = paquete.subarray(21 + idlen);
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.setPrivateKey(privada);
  const prk = hkdf(ecdh.computeSecret(efimera), deB64u(auth), Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), efimera]), 32);
  const cek = hkdf(prk, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(prk, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(cuerpo.subarray(cuerpo.length - 16));
  const claro = Buffer.concat([d.update(cuerpo.subarray(0, cuerpo.length - 16)), d.final()]);
  let i = claro.length - 1;
  while (i >= 0 && claro[i] === 0) i--;
  if (i < 0 || claro[i] !== 0x02) throw new Error("Falta el delimitador 0x02: el móvil tiraría el aviso.");
  return claro.subarray(0, i).toString("utf8");
}

const par = crypto.createECDH("prime256v1");
par.generateKeys();
const auth = b64u(crypto.randomBytes(16));
const aviso = { titulo: "La Peña", cuerpo: "Prueba de cifrado", url: "/" };
const paquete = cifrar(JSON.stringify(aviso), b64u(par.getPublicKey()), auth);
const leido = JSON.parse(descifrar(paquete, par.getPrivateKey(), auth));
if (leido.titulo !== aviso.titulo || leido.cuerpo !== aviso.cuerpo) throw new Error("El aviso descifrado no coincide.");
console.log("OK: el aviso se descifra como en el móvil y lleva su delimitador 0x02");
