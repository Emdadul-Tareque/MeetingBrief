import { meetingNotes } from "./meeting-content.js";
const date = (value) => Number.isFinite(value) && value >= 0 && value <= 8.64e15;
const string = (value, limit = 500) => typeof value === "string" ? value.slice(0, limit) : "";
const object = (value) => value && typeof value === "object" && !Array.isArray(value);

export function meetingPayload(meeting) {
  if (!object(meeting) || !date(meeting.start) || !date(meeting.duration) || !["ready", "done"].includes(meeting.status)) {
    throw new Error("A meeting has invalid sync data.");
  }
  const result = {
    source: string(meeting.source, 80) || "MeetingBrief",
    start: meeting.start, duration: meeting.duration, status: meeting.status,
    entries: Array.isArray(meeting.entries) ? meeting.entries.filter((row) =>
      row && date(row.second) && typeof row.text === "string" && ["mic", "tab"].includes(row.source))
      .map(({ second, text, source }) => ({ second, text, source })) : [],
    title: string(meeting.title, 120), participants: string(meeting.participants, 300),
    titleEdited: meeting.titleEdited === true, participantsEdited: meeting.participantsEdited === true,
    basicNotes: meeting.basicNotes === true, outputLanguage: meeting.outputLanguage === "en" ? "en" : "bn",
    finished: date(meeting.finished) ? meeting.finished : null,
    transcriptVersion: meeting.transcriptVersion === 2 ? 2 : null,
  };
  if (meeting.status === "done") {
    if (!object(meeting.notes)) throw new Error("A meeting has invalid sync data.");
    result.notes = meetingNotes(meeting.notes);
  }
  return result;
}

export function syncedMeeting(id, data, previous) {
  const payload = meetingPayload(data);
  const sameTranscript = JSON.stringify(previous?.entries ?? []) === JSON.stringify(payload.entries);
  return {
    ...payload, id,
    count: previous?.count ?? 0, progress: sameTranscript ? previous?.progress ?? {} : {},
    cloudTranscript: payload.status === "ready" && (!sameTranscript || previous?.cloudTranscript === true) && payload.entries.length > 0,
    warning: previous?.warning,
    groqTranscription: sameTranscript && previous?.groqTranscription === true,
    allowGemini: previous?.allowGemini, allowGroq: previous?.allowGroq, allowOpenRouter: previous?.allowOpenRouter,
  };
}

const uuid = (value) => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const safeModel = (value) => typeof value === "string" && /^[\w./-]{1,120}$/.test(value);

export function usagePayload(kind, row) {
  if (!row || !uuid(row.id) || !date(row.started) || !date(row.finished) || !["ok", "failed", "partial"].includes(row.outcome)) return null;
  const basics = { id: row.id, started: row.started, finished: row.finished, outcome: row.outcome };
  if (kind === "runs" && date(row.meetingStart) && ["analysis", "resume", "reprocess", "notes-retry"].includes(row.kind)) {
    return { ...basics, meetingId: string(row.meetingId, 120), meetingStart: row.meetingStart,
      source: string(row.source, 80), kind: row.kind };
  }
  if (kind !== "requests" || !["gemini", "openrouter", "groq", "deepseek"].includes(row.provider) ||
      !/^[\da-f]{16}$/i.test(row.fingerprint) || !["verify", "audio", "notes"].includes(row.stage)) return null;
  return { ...basics, provider: row.provider, fingerprint: row.fingerprint, model: safeModel(row.model) ? row.model : undefined,
    stage: row.stage, runId: uuid(row.runId) ? row.runId : undefined, track: ["mic", "tab"].includes(row.track) ? row.track : undefined,
    part: Number.isSafeInteger(row.part) ? row.part : undefined, http: Number.isSafeInteger(row.http) ? row.http : undefined };
}
