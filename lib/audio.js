/**
 * Pasar un audio a texto. Usa el mismo Groq que ya entiende los mensajes escritos (whisper-large-v3-turbo),
 * así que no hace falta ninguna cuenta ni clave nueva.
 */
const URL_GROQ = "https://api.groq.com/openai/v1/audio/transcriptions";
const MODELO = process.env.GROQ_AUDIO_MODEL || "whisper-large-v3-turbo";

export function hayAudio() {
  return Boolean(process.env.GROQ_API_KEY || process.env.LLM_API_KEY);
}

/** Devuelve { texto } o { error }. Nunca lanza. */
export async function transcribirBuffer(buffer, tipo = "audio/ogg") {
  const clave = process.env.GROQ_API_KEY || process.env.LLM_API_KEY;
  if (!clave) return { error: "Falta la clave del modelo." };
  if (!buffer || !buffer.length) return { error: "El audio viene vacío." };
  if (buffer.length > 24 * 1024 * 1024) return { error: "El audio es demasiado grande." };
  try {
    const forma = new FormData();
    forma.append("file", new Blob([buffer], { type: tipo }), "audio");
    forma.append("model", MODELO);
    forma.append("language", "es");
    forma.append("response_format", "json");
    const r = await fetch(URL_GROQ, { method: "POST", headers: { Authorization: `Bearer ${clave}` }, body: forma });
    if (!r.ok) {
      const detalle = (await r.text()).slice(0, 200);
      console.error("Groq audio:", r.status, detalle);
      return { error: `Groq contestó ${r.status}: ${detalle}` };
    }
    const d = await r.json();
    return { texto: (d.text || "").trim() };
  } catch (e) {
    console.error("Audio:", e.message);
    return { error: e.message };
  }
}
