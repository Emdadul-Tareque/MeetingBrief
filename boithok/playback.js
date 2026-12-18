import { countChunks, getChunks } from "./db.js";
import { RATE } from "./shared.js";
import { t } from "./i18n.js";

function waveHeader(bytes) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const write = (offset, text) => [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  write(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, bytes, true);
  return header;
}

export async function stereoWave(id) {
  const silence = new ArrayBuffer(512 * 1024);
  const body = [];
  let offset = 0;
  let next = 0;
  let count = await countChunks(id);
  for (; count > 0;) {
    const batch = await getChunks(id, next, undefined, 6);
    if (!batch.length) break;
    for (const chunk of batch) {
      const at = Math.round(chunk.offset * RATE) * 4;
      const bytes = chunk.mic.length * 4;
      if (at < offset || at + bytes > 2 ** 31 - 44 || chunk.mic.length !== chunk.tab.length) {
        throw new Error("This recording cannot be exported as a single WAV file.");
      }
      let gap = at - offset;
      while (gap >= silence.byteLength) {
        body.push(silence);
        gap -= silence.byteLength;
      }
      if (gap) body.push(silence.slice(0, gap));
      const data = new ArrayBuffer(bytes);
      const writer = new DataView(data);
      for (let i = 0; i < chunk.mic.length; i++) {
        writer.setInt16(i * 4, chunk.mic[i], true);
        writer.setInt16(i * 4 + 2, chunk.tab[i], true);
      }
      body.push(data);
      offset = at + bytes;
    }
    count -= batch.length;
    next = batch.at(-1).index + 1;
  }
  if (!offset) throw new Error("No audio is saved on this device.");
  return new Blob([waveHeader(offset), ...body], { type: "audio/wav" });
}

export function bindPlayback(getCurrent) {
  const $ = (id) => document.getElementById(id);
  const audio = $("meeting-audio");
  let meetingId;
  let audioUrl;
  let load;
  let generation = 0;
  function show(meeting) {
    if (meeting?.id !== meetingId) {
      generation++;
      meetingId = meeting?.id;
      load = undefined;
      audio.removeAttribute("src");
      audio.load();
      audio.hidden = true;
      $("save-wav").hidden = true;
      $("load-audio").hidden = false;
      $("audio-status").textContent = "";
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = undefined;
    }
    $("audio-controls").hidden = !meeting?.count || meeting.status === "recording";
  }
  async function prepare(second) {
    const meeting = getCurrent();
    if (!meeting?.count || meeting.id !== meetingId) return;
    const task = generation;
    try {
      if (!audioUrl) {
        $("audio-status").textContent = t("Loading audio…");
        load ??= stereoWave(meeting.id);
        const blob = await load;
        if (task !== generation) return;
        if (!audioUrl) {
          audioUrl = URL.createObjectURL(blob);
          audio.src = audioUrl;
        }
        audio.hidden = false;
        $("save-wav").hidden = false;
        $("load-audio").hidden = true;
        $("audio-status").textContent = "";
      }
      if (second === undefined) return;
      if (audio.readyState) audio.currentTime = Math.min(second, audio.duration || second);
      else audio.addEventListener("loadedmetadata", () => {
        if (task === generation) audio.currentTime = Math.min(second, audio.duration || second);
      }, { once: true });
    } catch (error) {
      if (task !== generation) return;
      load = undefined;
      $("audio-status").textContent = t(error.message);
    }
  }
  $("load-audio").addEventListener("click", () => void prepare());
  $("save-wav").addEventListener("click", () => {
    if (!audioUrl) return;
    Object.assign(document.createElement("a"), { href: audioUrl, download: "meetingbrief-audio.wav" }).click();
  });
  $("transcript").addEventListener("click", (event) => {
    const seek = event.target.closest("[data-audio-seek]");
    if (seek) void prepare(Number(seek.dataset.audioSeek));
  });
  return show;
}
