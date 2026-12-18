import { trackRequest } from "./usage-log.js";
import { jsonSchema } from "./groq.js";

export const OPENROUTER_AUDIO = "meta/muse-ember-1.1:free";
export const OPENROUTER_NOTES = "z-ai/glm-5.3:free";
const ROOT = "https://openrouter.ai/api/v1";
const provider = { require_parameters: true, max_price: { prompt: 0, completion: 0, request: 0, audio: 0 } };

async function request(key, path, body, reportStatus) {
  const response = await fetch(ROOT + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + key, ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(100_000),
  });
  reportStatus(response.status);
  if (!response.ok) throw new Error("OpenRouter HTTP " + response.status);
  return response.json();
}

export function verifyOpenRouter(key) {
  return trackRequest({ provider: "openrouter", key, stage: "verify" },
    async (status) => { await request(key, "/key", undefined, status); });
}

export function openRouterSpeech(key, audio, prompt, schema, trace) {
  const model = OPENROUTER_AUDIO;
  return trackRequest({ provider: "openrouter", key, model, stage: "audio", trace }, async (status) => {
    const data = await request(key, "/responses", {
      model, provider, max_output_tokens: 4096,
      input: [{ role: "user", content: [
        { type: "input_text", text: prompt + " Timestamps are seconds from the start of this supplied audio. Use an empty list for silence." },
        { type: "input_audio", input_audio: { data: audio, format: "wav" } },
      ] }],
      text: { format: { type: "json_schema", name: "meeting_transcript", strict: true, schema: jsonSchema(schema) } },
    }, status);
    const text = data.output?.filter((item) => item.type === "message")
      .flatMap((item) => item.content ?? []).filter((item) => item.type === "output_text").map((item) => item.text).join("");
    if (data.status !== "completed" || !text) throw new Error("OpenRouter did not return a complete transcript.");
    const result = JSON.parse(text);
    if (!Array.isArray(result?.speech) || !result.speech.every((row) =>
      Number.isFinite(row?.second) && typeof row.text === "string")) throw new Error("Invalid OpenRouter transcript.");
    return result.speech;
  });
}

export function openRouterNotes(key, system, text, schema, trace, validate) {
  const model = OPENROUTER_NOTES;
  return trackRequest({ provider: "openrouter", key, model, stage: "notes", trace }, async (status) => {
    const data = await request(key, "/chat/completions", {
      model, provider, max_tokens: 4096,
      messages: [{ role: "system", content: system }, { role: "user", content: text }],
      response_format: { type: "json_schema", json_schema: { name: "meeting_notes", strict: true, schema: jsonSchema(schema) } },
    }, status);
    const choice = data.choices?.[0];
    if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
      throw new Error("OpenRouter did not return complete meeting notes.");
    }
    return validate(JSON.parse(choice.message.content));
  });
}
