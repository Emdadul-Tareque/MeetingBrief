import { countChunks, getChunks, getMeeting, listMeetings, meetingLock, restoreMeetings } from "./db.js";

const FORMAT = "meetingbrief-backup";
export const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
const string = (value) => typeof value === "string";
const number = (value) => Number.isFinite(value) && value >= 0;
const strings = (value) => Array.isArray(value) && value.every(string);

function encode(samples) {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function decode(encoded) {
  if (!string(encoded) || encoded.length > 640_000) throw new Error("Invalid audio chunk.");
  const raw = atob(encoded);
  if (raw.length % 2) throw new Error("Invalid audio sample data.");
  return new Int16Array(Uint8Array.from(raw, (char) => char.charCodeAt(0)).buffer);
}

export async function buildBackup(includeAudio) {
  const parts = [`{"format":"${FORMAT}","version":1,"createdAt":"${new Date().toISOString()}","records":[`];
  let total = 0;
  let size = 0;
  for (const { id } of await listMeetings()) {
    await meetingLock(id, async (lock) => {
      if (!lock) throw new Error("A meeting is being edited or analyzed. Try again when it finishes.");
      const meeting = await getMeeting(id);
      if (!meeting || meeting.status === "recording" || (meeting.status !== "done" && (!includeAudio || !(await countChunks(id))))) return;
      const metadata = JSON.stringify(meeting);
      parts.push((total ? "," : "") + '{"meeting":' + metadata + ',"audio":[');
      size += new Blob([metadata]).size;
      let first = true;
      if (includeAudio && meeting.count) {
        const count = await countChunks(id);
        let next = 0;
        for (let saved = 0; saved < count;) {
          const batch = await getChunks(id, next, undefined, 8);
          for (const chunk of batch) {
            const data = JSON.stringify({ index: chunk.index, offset: chunk.offset, micPeak: chunk.micPeak,
              tabPeak: chunk.tabPeak, mic: encode(chunk.mic), tab: encode(chunk.tab) });
            size += data.length + 1;
            if (size > MAX_BACKUP_BYTES) throw new Error("This backup exceeds 512 MB. Try backing up without audio.");
            parts.push((first ? "" : ",") + data);
            first = false;
          }
          saved += batch.length;
          if (!batch.length) throw new Error("Saved audio changed during backup. Try again.");
          next = batch.at(-1).index + 1;
        }
      }
      parts.push("]}");
      total++;
    });
  }
  if (!total) throw new Error("There are no eligible meetings to back up.");
  parts.push("]}");
  const blob = new Blob(parts, { type: "application/json" });
  if (blob.size > MAX_BACKUP_BYTES) throw new Error("This backup exceeds 512 MB. Try backing up without audio.");
  return blob;
}

function validateRecord(record) {
  const { meeting: m, audio } = record ?? {};
  if (!m || !string(m.id) || !m.id || m.id.length > 120 || !string(m.source) ||
      !number(m.start) || m.start > 8.64e15 || !number(m.duration) || !["ready", "done"].includes(m.status) ||
      !Array.isArray(m.entries) || !m.entries.every((row) => row && number(row.second) && string(row.text) && ["mic", "tab"].includes(row.source)) ||
      !Array.isArray(audio)) throw new Error("Invalid meeting backup.");
  const notes = m.notes;
  if (m.status === "done" && (!notes || !strings(notes.summary) || !strings(notes.decisions) || !Array.isArray(notes.tasks) ||
      !notes.tasks.every((task) => task && string(task.task) && string(task.owner) && string(task.deadline)))) {
    throw new Error("Invalid meeting notes.");
  }
  if (m.status === "ready" && !audio.length) throw new Error("An unfinished meeting has no saved audio.");
  const indices = new Set();
  const chunks = audio.map((chunk) => {
    if (!chunk || !Number.isSafeInteger(chunk.index) || chunk.index < 0 || chunk.index > 100_000 ||
        indices.has(chunk.index) || !number(chunk.offset) || !number(chunk.micPeak) || !number(chunk.tabPeak)) {
      throw new Error("Invalid audio chunk.");
    }
    const mic = decode(chunk.mic);
    const tab = decode(chunk.tab);
    if (!mic.length || mic.length !== tab.length) throw new Error("Invalid audio sample data.");
    indices.add(chunk.index);
    return { meeting: m.id, index: chunk.index, offset: chunk.offset, micPeak: chunk.micPeak, tabPeak: chunk.tabPeak, mic, tab };
  });
  const progress = Object.fromEntries(Object.entries(m.progress ?? {}).filter(([key, value]) => /^\d+:(mic|tab)$/.test(key) && value === true));
  return {
    meeting: { id: m.id, source: m.source, start: m.start, duration: m.duration, status: m.status,
      entries: m.entries, notes: m.status === "done" ? notes : undefined, count: chunks.reduce((max, chunk) => Math.max(max, chunk.index + 1), 0), progress,
      title: string(m.title) ? m.title : "", participants: string(m.participants) ? m.participants : "",
      basicNotes: m.basicNotes === true, groqTranscription: m.groqTranscription === true,
      allowGemini: typeof m.allowGemini === "boolean" ? m.allowGemini : undefined,
      allowGroq: m.allowGroq === true, allowOpenRouter: m.allowOpenRouter === true,
      titleEdited: m.titleEdited === true, participantsEdited: m.participantsEdited === true,
      warning: string(m.warning) ? m.warning : "", outputLanguage: m.outputLanguage === "en" ? "en" : "bn",
      transcriptVersion: m.transcriptVersion === 2 ? 2 : undefined, finished: number(m.finished) ? m.finished : undefined },
    audio: chunks,
  };
}

export async function importBackup(blob) {
  if (blob.size > MAX_BACKUP_BYTES) throw new Error("This backup exceeds 512 MB. Try backing up without audio.");
  const data = JSON.parse(await blob.text());
  if (data?.format !== FORMAT || data.version !== 1 || !Array.isArray(data.records)) throw new Error("Select a MeetingBrief backup file.");
  const records = data.records.map(validateRecord);
  const unique = new Set(records.map(({ meeting }) => meeting.id));
  if (unique.size !== records.length) throw new Error("The backup contains duplicate meeting IDs.");
  return { restored: await restoreMeetings(records), total: records.length };
}
