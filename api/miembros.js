import { leerFichero, escribirFichero, normalizar, respuesta, resolverPersona, cargarAlias } from "../lib/gh.js";
import { configTelegram } from "../lib/telegram.js";
import { transcribirBuffer } from "../lib/audio.js";
import { revisarCifrado, clavePublica, suscribir, darDeBaja, guardarPreferencias, leerPush, preferenciasDe, dispositivosDe, avisar, enviarA, guardarPush } from "../lib/push.js";

async function leerCuerpo(req) {
  const trozos = [];
  for await (const t of req) trozos.push(t);
  try {
    return JSON.parse(Buffer.concat(trozos).toString("utf8") || "{}");
  } catch {
    return null;
  }
}

/** Un wav pequeño (un pitido de un segundo) para comprobar que el modelo de audio responde. */
function pitido() {
  const hz = 8000, segundos = 1, muestras = hz * segundos;
  const datos = Buffer.alloc(44 + muestras * 2);
  datos.write("RIFF", 0);
  datos.writeUInt32LE(36 + muestras * 2, 4);
  datos.write("WAVEfmt ", 8);
  datos.writeUInt32LE(16, 16);
  datos.writeUInt16LE(1, 20);
  datos.writeUInt16LE(1, 22);
  datos.writeUInt32LE(hz, 24);
  datos.writeUInt32LE(hz * 2, 28);
  datos.writeUInt16LE(2, 32);
  datos.writeUInt16LE(16, 34);
  datos.write("data", 36);
  datos.writeUInt32LE(muestras * 2, 40);
  for (let i = 0; i < muestras; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / hz) * 8000);
    datos.writeInt16LE(v, 44 + i * 2);
  }
  return datos;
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

  // Notificaciones push de la app: aquí mismo, para no pasar de las 12 funciones.
  if (accion.startsWith("push_")) {
    const persona = quien;
    try {
      if (accion === "push_clave") {
        if (!clavePublica()) return respuesta(res, 503, { ok: false, error: "Los avisos todavía no están encendidos." });
        return respuesta(res, 200, { ok: true, clave: clavePublica() });
      }
      if (!persona) return respuesta(res, 400, { ok: false, error: "Dime quién eres para los avisos." });
      if (accion === "push_suscribir") {
        const r = await suscribir(persona, cuerpo.suscripcion, cuerpo.navegador);
        return respuesta(res, 200, { ok: true, persona, dispositivos: r.dispositivos });
      }
      if (accion === "push_baja") {
        const r = await darDeBaja(persona, (cuerpo.endpoint || "").toString());
        return respuesta(res, 200, { ok: true, persona, quitados: r.quitados });
      }
      if (accion === "push_preferencias") {
        const prefs = await guardarPreferencias(persona, cuerpo.preferencias);
        return respuesta(res, 200, { ok: true, persona, preferencias: prefs });
      }
      if (accion === "audio_prueba") {
        // Comprueba que el modelo de audio contesta, con un pitido de un segundo. No manda nada a nadie.
        const cfgTg = (await configTelegram()) || {};
        const secretoBueno = process.env.TELEGRAM_SECRET || cfgTg.secreto || "";
        if (!secretoBueno || (cuerpo.secreto || "").toString() !== secretoBueno) {
          return respuesta(res, 401, { ok: false, error: "No." });
        }
        const { texto, error } = await transcribirBuffer(pitido(), "audio/wav");
        return respuesta(res, 200, error ? { ok: false, error } : { ok: true, texto });
      }
      if (accion === "push_prueba") {
        // Un aviso de prueba, solo a los dispositivos de esa persona. Texto fijo y neutro.
        // Cerrado con el mismo secreto que el webhook del bot: sin él, no manda nada.
        const cfgTg = (await configTelegram()) || {};
        const secretoBueno = process.env.TELEGRAM_SECRET || cfgTg.secreto || "";
        const dado = (cuerpo.secreto || "").toString();
        if (!secretoBueno || dado !== secretoBueno) {
          return respuesta(res, 401, { ok: false, error: "No." });
        }
        // Con solo_probar no se manda nada: se cifra y se descifra aquí, como haría el móvil.
        if (cuerpo.solo_probar) {
          return respuesta(res, 200, { ok: revisarCifrado() });
        }
        const { datos, sha } = await leerPush();
        const mios = dispositivosDe(datos, persona);
        if (!mios.length) return respuesta(res, 200, { ok: true, dispositivos: 0, enviados: 0, motivo: "sin dispositivo" });
        const resultados = [];
        const caducados = [];
        for (const d of mios) {
          let r = "error";
          try {
            r = await enviarA(d, {
              titulo: "Prueba de avisos",
              cuerpo: "Si ves esto, los avisos de la Peña ya funcionan en este móvil.",
              url: "/",
              etiqueta: "prueba",
              tipo: "prueba",
            });
          } catch (e) {
            r = `error: ${e.message}`;
          }
          resultados.push(r);
          if (r === "caducado") caducados.push(d.endpoint);
        }
        if (caducados.length) {
          datos.suscripciones = datos.suscripciones.filter((x) => !caducados.includes(x.endpoint));
          await guardarPush(datos, `Push: quito un dispositivo caducado de ${persona}`, sha).catch(() => {});
        }
        return respuesta(res, 200, {
          ok: true,
          dispositivos: mios.length,
          enviados: resultados.filter((r) => r === "ok").length,
          resultados,
        });
      }

      if (accion === "push_estado") {
        const { datos } = await leerPush();
        const prefs = preferenciasDe(datos, persona);
        return respuesta(res, 200, {
          ok: true,
          persona,
          dispositivos: dispositivosDe(datos, persona).length,
          preferencias: prefs,
          avisos: ["bote", "pago", "recordatorio"].filter((x) => prefs[x]),
        });
      }
      return respuesta(res, 400, { ok: false, error: "Esa acción de avisos no existe." });
    } catch (e) {
      console.error("Push:", e);
      const codigo = e.codigo === 502 ? 502 : 400;
      return respuesta(res, codigo, { ok: false, error: e.message || "No he podido con los avisos." });
    }
  }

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

    // A quien entra se le avisa al móvil (nunca a quien hace el cambio).
    // Lo que le toca se lee del motor, que ya sabe si el peso es «doble», «mitad» o euros.
    let toca = {};
    try {
      const r = await fetch(`${process.env.WEB_BASE || "https://pena-estado.vercel.app"}/api/estado`, {
        headers: { "Cache-Control": "no-cache" },
      });
      if (r.ok) {
        const d = await r.json();
        const b = (d.botes || []).find((x) => x.id === bote);
        for (const det of (b && b.miembros_detalle) || []) toca[normalizar(det.nombre)] = Number(det.toca);
      }
    } catch (e) {
      console.error("Aviso de bote sin importe:", e.message);
    }
    for (const n of entran) {
      if (normalizar(n) === normalizar(quien)) continue;
      const cuota = Number.isFinite(toca[normalizar(n)]) && toca[normalizar(n)] > 0 ? toca[normalizar(n)] : null;
      await avisar("bote", n, {
        titulo: `Te han metido en ${ficha.nombre || bote}`,
        cuerpo: cuota ? `Te tocan ${new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(cuota)}.` : "Mira lo que te toca.",
        url: `/bote/${bote}`,
        etiqueta: `bote-${bote}`,
        tipo: "bote",
      }).catch((e) => console.error("Push:", e.message));
    }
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
