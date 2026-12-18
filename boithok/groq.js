import { trackRequest } from "./usage-log.js";
export const GROQ_SPEECH = "whisper-large-v3";
export const GROQ_NOTES = "openai/gpt-oss-120b";
const SPEECH_MODELS = [GROQ_SPEECH, "whisper-large-v3-turbo"];
const ROOT = "https://api.groq.com/openai/v1";

async function request(key, path, options, reportStatus) {
  const result = await fetch(ROOT + path, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
    headers: { ...options.headers, Authorization: "Bearer " + key },
  });
  reportStatus(result.status);
  if (!result.ok) throw Object.assign(new Error("Groq HTTP " + result.status), { status: result.status });
  return result.json();
}

export function groqCredentials(config) {
  const credentials = [];
  for (const [key, model] of [[config.groqKey, config.groqSpeechModel], [config.groqBackupKey, config.groqBackupSpeechModel]]) {
    if (key && !credentials.some((item) => item.key === key)) credentials.push({ key, model: groqSpeechModel(model) });
  }
  return credentials;
}

export function groqSpeechModel(model) {
  return SPEECH_MODELS.includes(model) ? model : GROQ_SPEECH;
}

export function verifyGroq(key, model) {
  return trackRequest({ provider: "groq", key, stage: "verify" }, async (reportStatus) => {
    const { data } = await request(key, "/models", {}, reportStatus);
    if (!Array.isArray(data)) throw new Error("Could not read the Groq model list.");
    const models = new Set(data.filter((entry) => entry?.active !== false).map((entry) => entry?.id));
    if (!SPEECH_MODELS.includes(model) || !models.has(model)) {
      throw new Error("The selected Groq transcription model is unavailable for this key.");
    }
    return { notesAvailable: models.has(GROQ_NOTES) };
  });
}

export async function groqSpeech(key, wav, model = GROQ_SPEECH, trace) {
  const form = new FormData();
  form.set("model", model);
  form.set("file", new Blob([wav], { type: "audio/wav" }), "meeting.wav");
  form.set("response_format", "verbose_json");
  form.set("timestamp_granularities[]", "segment");
  form.set("temperature", "0");
  // Whisper treats the prompt as a spelling and style hint. Keep language detection automatic.
  form.set("prompt", "বাংলা (বাংলাদেশ) ও English কথোপকথন। বাংলা বাংলা লিপিতে, English in Latin script. নাম, সময়, সংখ্যা ও technical terms উচ্চারণ অনুযায়ী।");
  return trackRequest({ provider: "groq", key, model, stage: "audio", trace }, async (reportStatus) => {
    const result = await request(key, "/audio/transcriptions", { method: "POST", body: form }, reportStatus);
    if (!Array.isArray(result.segments)) {
      if (typeof result.text === "string" && !result.text.trim()) return [];
      throw new Error("Groq did not return timestamped speech.");
    }
    if (!result.segments.every((row) => Number.isFinite(row?.start) && typeof row.text === "string")) {
      throw new Error("Groq did not return timestamped speech.");
    }
    return result.segments.map((row) => ({ second: row.start, text: row.text }));
  });
}


// Gemini's response schema uses uppercase type names. Groq expects JSON Schema.
export function jsonSchema(schema) {
  const type = schema.type.toLowerCase();
  if (type === "array") return { type, items: jsonSchema(schema.items) };
  if (type !== "object") return { type };
  return {
    type,
    properties: Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, jsonSchema(value)])),
    required: schema.required,
    additionalProperties: false,
  };
}

export function groqNotes(key, system, text, schema, trace, validate) {
  return trackRequest({ provider: "groq", key, model: GROQ_NOTES, stage: "notes", trace }, async (reportStatus) => {
    const result = await request(key, "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: GROQ_NOTES,
        messages: [{ role: "system", content: system }, { role: "user", content: text }],
        response_format: { type: "json_schema", json_schema: { name: "meeting_notes", strict: true, schema: jsonSchema(schema) } },
        reasoning_effort: "low",
        max_completion_tokens: 2048,
      }),
    }, reportStatus);
    const choice = result.choices?.[0];
    if (choice?.finish_reason === "length") {
      throw Object.assign(new Error("Groq notes hit the output limit."), { status: 413 });
    }
    if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
      throw new Error("Groq did not return complete meeting notes.");
    }
    return validate(JSON.parse(choice.message.content));
  });
}
