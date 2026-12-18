import { dateLabel, dateRangePicker } from "./date-picker.js";
import { calendarLink } from "./action-calendar.js";
import { bindPlayback } from "./playback.js";
import { bindEditors } from "./edit-content.js";
import { localDay, meetingNotes, TASK_STATES } from "./meeting-content.js";
import { geminiKeys, MAX_BACKUP_KEYS } from "./gemini-keys.js";
import { OPENROUTER_AUDIO, OPENROUTER_NOTES, verifyOpenRouter } from "./openrouter.js";
import { groqSpeechModel, verifyGroq } from "./groq.js";
import { language, localize, t } from "./i18n.js";
import { analyze, draftMeetingNotes, modelName, validModel, verifyModel } from "./gemini.js";
import { deleteMeeting, getMeeting, saveMeeting, listMeetings, meetingLock, onChange } from "./db.js";
import { SOURCES, callWorker, clock, settings, toBengali } from "./shared.js";

const $ = (id) => document.getElementById(id);
const formatDate = (date, locale = language) => new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en", { dateStyle: "medium", timeStyle: "short" }).format(date);
const statuses = { recording: "রেকর্ডিং চলছে", ready: "অডিও সংরক্ষিত", done: "নোট প্রস্তুত" };
const tasksInProgress = new Map();
const failures = new Map();
const params = new URL(location.href).searchParams;
let selected = params.get("meeting");
let transcriptOpen = false;
let current;
let renderSequence = 0;
let recordingRange = ["", ""];

function setStatus(id, value, error = false) {
  const element = $(id);
  element.classList.toggle("error", error);
  element.textContent = value;
}

function toggleSettings(open) {
  $("settings-panel").hidden = !open;
  $("settings-button").setAttribute("aria-expanded", String(open));
}

async function displaySettings() {
  const config = await settings();
  if (!$("model").value) $("model").value = config.model;
  $("api-key").placeholder = config.apiKey ? t("কী সংরক্ষিত আছে") : t("কী পেস্ট করুন");
  $("remove-api").hidden = !config.apiKey;
  renderGeminiBackups(config);
  const stored = geminiKeys(config).length;
  $("gemini-key-count").textContent = t("{count} / {max} keys").replace("{count}", formatCount(stored)).replace("{max}", formatCount(MAX_BACKUP_KEYS + 1));
  for (const provider of aiForms) {
    $(provider.id + "-key").placeholder = config[provider.key] ? t("কী সংরক্ষিত আছে") : t("কী পেস্ট করুন");
    $("remove-" + provider.id).hidden = !config[provider.key];
    $(provider.id + "-speech").value = groqSpeechModel(config[provider.model]);
  }
  $("openrouter-key").placeholder = config.openRouterKey ? t("কী সংরক্ষিত আছে") : t("কী পেস্ট করুন");
  $("remove-openrouter").hidden = !config.openRouterKey;
  $("openrouter-audio").textContent = OPENROUTER_AUDIO;
  $("openrouter-notes").textContent = OPENROUTER_NOTES;
  return config;
}

async function updateMic() {
  const permission = await navigator.permissions.query({ name: "microphone" });
  const granted = permission.state === "granted";
  $("mic-device").disabled = !granted;
  $("mic-permission").textContent = granted ? t("মাইক্রোফোন পরীক্ষা করুন") : t("মাইক্রোফোনের অনুমতি দিন");
  setStatus("mic-status", granted ? t("মাইক্রোফোনের অনুমতি আছে।") : t("মাইক্রোফোনের অনুমতি প্রয়োজন।"));
  const select = $("mic-device");
  const { micId } = await settings();
  const options = [new Option(t("সিস্টেমের ডিফল্ট"), "")];
  if (granted) {
    for (const device of await navigator.mediaDevices.enumerateDevices()) {
      if (device.kind !== "audioinput" || !device.deviceId || device.deviceId === "default" || device.deviceId === "communications") continue;
      options.push(new Option(device.label || t("মাইক্রোফোন"), device.deviceId));
    }
    if (micId && !options.some((option) => option.value === micId)) {
      options.push(new Option(t("আগের মাইক্রোফোন (এখন সংযুক্ত নেই)"), micId));
    }
  }
  select.replaceChildren(...options);
  select.value = micId;
  return granted;
}

$("settings-button").addEventListener("click", () => {
  const open = $("settings-panel").hidden;
  toggleSettings(open);
  if (open) $("settings-panel").scrollIntoView({ block: "nearest" });
});
$("close-settings").addEventListener("click", () => toggleSettings(false));
$("api-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("save-api").disabled = true;
  $("remove-api").disabled = true;
  setStatus("api-status", t("যাচাই হচ্ছে…"));
  try {
    const entered = $("api-key").value.trim();
    const model = modelName($("model").value);
    if (!validModel(model)) throw new Error(t("বৈধ Gemini মডেলের নাম দিন।"));
    await navigator.locks.request("meetingbrief-gemini-settings", async () => {
      const config = await settings();
      const keys = entered ? [entered] : config.apiKey ? [config.apiKey] : geminiKeys(config).filter((key) => !config.geminiBackupModels?.[key]);
      if (!keys.length) throw new Error(t("Gemini API কী দিন।"));
      let lastError;
      for (const key of keys) {
        try {
          await verifyModel(key, model);
          const backupModels = { ...config.geminiBackupModels };
          delete backupModels[entered];
          await chrome.storage.local.set(entered
            ? { apiKey: entered, model, geminiBackupKeys: config.geminiBackupKeys.filter((backup) => backup !== entered), geminiBackupModels: backupModels }
            : { model });
          return;
        } catch (error) { lastError = error; }
      }
      throw lastError;
    });
    $("api-key").value = "";
    $("model").value = model;
    await displaySettings();
    setStatus("api-status", t("Gemini কী ও মডেল সংরক্ষিত হয়েছে।"));
  } catch (error) {
    setStatus("api-status", t(error.message), true);
  } finally {
    $("save-api").disabled = false;
    $("remove-api").disabled = false;
  }
});

$("remove-api").addEventListener("click", async () => {
  await navigator.locks.request("meetingbrief-gemini-settings", () => chrome.storage.local.remove("apiKey"));
  $("api-key").value = "";
  await displaySettings();
  setStatus("api-status", t("ব্রাউজার থেকে API কী সরানো হয়েছে।"));
});

function renderGeminiBackups(config) {
  const list = $("gemini-backup-list");
  $("gemini-backup-key").disabled = $("add-gemini-backup").disabled = config.geminiBackupKeys.length >= MAX_BACKUP_KEYS;
  $("gemini-backup-model").disabled = $("gemini-backup-key").disabled;
  list.replaceChildren(...config.geminiBackupKeys.map((key, index) => {
    const item = document.createElement("li");
    const label = t("Backup key {number}").replace("{number}", index + 1);
    const button = Object.assign(document.createElement("button"), {
      type: "button", className: "button ghost small", textContent: t("কী সরান"),
    });
    button.setAttribute("aria-label", t("Remove backup key {number}").replace("{number}", index + 1));
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await navigator.locks.request("meetingbrief-gemini-settings", async () => {
          const current = await settings();
          const models = { ...current.geminiBackupModels };
          delete models[key];
          await chrome.storage.local.set({ geminiBackupKeys: current.geminiBackupKeys.filter((backup) => backup !== key), geminiBackupModels: models });
        });
        await displaySettings();
        setStatus("gemini-backup-status", t("Backup key removed."));
      } catch (error) {
        setStatus("gemini-backup-status", t(error.message), true);
      } finally { button.disabled = false; }
    });
    const modelInput = Object.assign(document.createElement("input"), {
      type: "text", value: config.geminiBackupModels?.[key] ?? "",
      placeholder: config.model, spellcheck: false,
    });
    modelInput.setAttribute("aria-label", label + " · " + t("মডেল"));
    const saveModel = Object.assign(document.createElement("button"), {
      type: "button", className: "button ghost small", textContent: t("মডেল সেভ করুন"),
    });
    const modelField = document.createElement("label");
    modelField.textContent = label + " · " + t("মডেল");
    modelField.append(modelInput);
    modelInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      saveModel.click();
    });
    saveModel.addEventListener("click", async () => {
      saveModel.disabled = button.disabled = true;
      setStatus("gemini-backup-status", t("যাচাই হচ্ছে…"));
      try {
        const model = modelName(modelInput.value);
        await navigator.locks.request("meetingbrief-gemini-settings", async () => {
          const current = await settings();
          if (!current.geminiBackupKeys.includes(key)) return;
          await verifyBackupModel(key, model || current.model);
          const models = { ...current.geminiBackupModels };
          if (model) models[key] = model;
          else delete models[key];
          await chrome.storage.local.set({ geminiBackupModels: models });
        });
        await displaySettings();
        setStatus("gemini-backup-status", t("Gemini ব্যাকআপ মডেল সেভ হয়েছে।"));
      } catch (error) {
        setStatus("gemini-backup-status", t(error.message), true);
      } finally { saveModel.disabled = button.disabled = false; }
    });
    const actions = document.createElement("div");
    actions.className = "button-row";
    actions.append(saveModel, button);
    item.append(modelField, actions);
    return item;
  }));
}

async function verifyBackupModel(key, model) {
  if (!validModel(model)) throw new Error(t("বৈধ Gemini মডেলের নাম দিন।"));
  await verifyModel(key, model);
}

$("gemini-backup-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("gemini-backup-key");
  const button = $("add-gemini-backup");
  if (button.disabled) return;
  button.disabled = true;
  setStatus("gemini-backup-status", t("যাচাই হচ্ছে…"));
  try {
    const key = input.value.trim();
    if (!key) throw new Error("Enter a backup Gemini key.");
    await navigator.locks.request("meetingbrief-gemini-settings", async () => {
      const config = await settings();
      if (geminiKeys(config).includes(key)) throw new Error("This Gemini key is already saved.");
      if (config.geminiBackupKeys.length >= MAX_BACKUP_KEYS) throw new Error("You can add up to four Gemini backup keys.");
      const model = modelName($("gemini-backup-model").value);
      await verifyBackupModel(key, model || config.model);
      await chrome.storage.local.set({
        geminiBackupKeys: [...config.geminiBackupKeys, key],
        geminiBackupModels: model ? { ...config.geminiBackupModels, [key]: model } : config.geminiBackupModels,
      });
    });
    input.value = "";
    await displaySettings();
    $("gemini-backup-model").value = "";
    setStatus("gemini-backup-status", t("Gemini backup key saved."));
  } catch (error) {
    setStatus("gemini-backup-status", t(error.message), true);
  } finally { button.disabled = $("gemini-backup-key").disabled; }
});

const aiForms = [
  { id: "groq", key: "groqKey", model: "groqSpeechModel", other: "groqBackupKey", label: "Groq" },
  { id: "groq-backup", key: "groqBackupKey", model: "groqBackupSpeechModel", other: "groqKey", label: "Groq" },
];

for (const form of aiForms) {
  const input = $(form.id + "-key");
  const save = $("save-" + form.id);
  const remove = $("remove-" + form.id);
  const messageId = form.id + "-status";
  $(form.id + "-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const model = $(form.id + "-speech").value;
    save.disabled = remove.disabled = true;
    setStatus(messageId, t("যাচাই হচ্ছে…"));
    try {
      const notesAvailable = await navigator.locks.request("meetingbrief-extra-ai-settings", async () => {
        const config = await settings();
        const key = input.value.trim() || config[form.key];
        if (!key) throw new Error("Enter a Groq API key.");
        if (key === config[form.other]) throw new Error("This Groq key is already saved.");
        const capabilities = await verifyGroq(key, model);
        await chrome.storage.local.set({ [form.key]: key, [form.model]: model });
        return capabilities.notesAvailable;
      });
      input.value = "";
      await displaySettings();
      setStatus(messageId, t(notesAvailable ? "Groq key and model saved." : "Groq transcription saved. GPT OSS 120B was not listed for this key."));
    } catch (error) {
      const message = / HTTP (401|403)$/.test(error.message)
        ? t("{provider} did not accept this API key.").replace("{provider}", form.label)
        : / HTTP \d+$/.test(error.message) || error instanceof TypeError
          ? t("Verification failed. Check the API key, balance, and connection.") : t(error.message);
      setStatus(messageId, message, true);
    } finally { save.disabled = remove.disabled = false; }
  });
  remove.addEventListener("click", async () => {
    await navigator.locks.request("meetingbrief-extra-ai-settings", () => chrome.storage.local.remove(form.key));
    input.value = "";
    await displaySettings();
    setStatus(messageId, t("ব্রাউজার থেকে API কী সরানো হয়েছে।"));
  });
}

$("openrouter-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("openrouter-key");
  $("save-openrouter").disabled = $("remove-openrouter").disabled = true;
  setStatus("openrouter-status", t("যাচাই হচ্ছে…"));
  try {
    const key = input.value.trim() || (await settings()).openRouterKey;
    if (!key) throw new Error(t("OpenRouter API কী দিন।"));
    await verifyOpenRouter(key);
    await chrome.storage.local.set({ openRouterKey: key });
    input.value = "";
    await displaySettings();
    setStatus("openrouter-status", t("OpenRouter কী সেভ হয়েছে।"));
  } catch (error) {
    setStatus("openrouter-status", error.message, true);
  } finally { $("save-openrouter").disabled = $("remove-openrouter").disabled = false; }
});
$("remove-openrouter").addEventListener("click", async () => {
  await chrome.storage.local.remove("openRouterKey");
  $("openrouter-key").value = "";
  await displaySettings();
  setStatus("openrouter-status", t("ব্রাউজার থেকে API কী সরানো হয়েছে।"));
});

$("mic-permission").addEventListener("click", async () => {
  const button = $("mic-permission");
  button.disabled = true;
  try {
    const { micId } = await settings();
    const audio = micId ? { deviceId: { exact: micId } } : true;
    const stream = await navigator.mediaDevices.getUserMedia({ audio });
    stream.getTracks().forEach((track) => track.stop());
    await updateMic();
  } catch {
    setStatus("mic-status", t("মাইক্রোফোন চালু হয়নি। Chrome-এর সাইট সেটিংস ও ডিভাইসের অনুমতি পরীক্ষা করুন।"), true);
  } finally {
    button.disabled = false;
  }
});
$("mic-device").addEventListener("change", () => chrome.storage.local.set({ micId: $("mic-device").value }));
navigator.mediaDevices?.addEventListener("devicechange", () => void updateMic().catch(() => {}));

function el(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function selectMeeting(id, push = true) {
  if (selected !== id) transcriptOpen = false;
  selected = id;
  const url = new URL(location.href);
  if (id) url.searchParams.set("meeting", id);
  else url.searchParams.delete("meeting");
  url.searchParams.delete("analyze");
  history[push ? "pushState" : "replaceState"](null, "", url);
  return refresh();
}

const formatCount = (value) => language === "bn" ? toBengali(value) : String(value);

function renderLibrary(meetings) {
  $("stat-meetings").textContent = formatCount(meetings.length);
  $("stat-ready").textContent = formatCount(meetings.filter((meeting) => meeting.status === "done").length);
  $("stat-open").textContent = formatCount(meetings.reduce((total, meeting) =>
    total + (meeting.notes?.tasks ?? []).filter((task) => task.state !== "done").length, 0));
  const query = $("recording-search").value.trim().toLocaleLowerCase();
  const [from, to] = recordingRange;
  const source = $("recording-source").value;
  const matching = meetings.filter((meeting) => {
    const day = localDay(new Date(meeting.start));
    if ((from && day < from) || (to && day > to) || (source && meeting.source !== source)) return false;
    return !query || [meeting.title, meeting.participants, meeting.source, formatDate(meeting.start)]
      .some((value) => value?.toLocaleLowerCase().includes(query)) ||
      meeting.entries.some(({ text }) => text.toLocaleLowerCase().includes(query));
  });
  $("recording-search").disabled = meetings.length === 0;
  if (!meetings.length) $("recording-search").value = "";
  $("count").textContent = language === "bn" ? toBengali(matching.length) : String(matching.length);
  const buttons = matching.map((meeting) => {
    const button = el("button");
    button.type = "button";
    button.classList.toggle("active", meeting.id === selected);
    if (meeting.id === selected) button.setAttribute("aria-current", "true");
    const icon = el("span", "", "library-icon");
    const logo = { "WhatsApp Web": "whatsapp.svg", "Google Meet": "google-meet.svg" }[meeting.source];
    if (typeof logo === "string") {
      const image = el("img");
      image.src = "icons/" + logo;
      image.alt = meeting.source;
      icon.append(image);
    } else {
      icon.textContent = "•";
      icon.setAttribute("aria-hidden", "true");
    }
    const info = el("span", "", "library-label");
    info.append(el("strong", meeting.title || meeting.source),
      el("span", [meeting.participants, formatDate(meeting.start), meeting.duration ? clock(meeting.duration) : ""].filter(Boolean).join(" · ")));
    button.append(icon, info);
    button.addEventListener("click", () => {
      if (selected !== meeting.id) {
        void selectMeeting(meeting.id);
        if (query && meeting.entries.some(({ text }) => text.toLocaleLowerCase().includes(query))) transcriptOpen = true;
      }
    });
    return button;
  });
  if (!buttons.length) buttons.push(el("p", t(meetings.length ? "কোনো মিল পাওয়া যায়নি।" : "এখনো কোনো রেকর্ডিং নেই।")));
  $("library").replaceChildren(...buttons);
}

function list(id, rows, fallback) {
  const nodes = rows?.length ? rows.map((value) => el("li", value)) : [el("li", fallback, "missing")];
  $(id).replaceChildren(...nodes);
}

function labelFor(source, locale = language) {
  return t(SOURCES.find((item) => item.key === source)?.label ?? "অডিও", locale);
}

function sourceButton(meeting, notes, kind, item) {
  const match = notes.evidence?.find((row) => row.kind === kind && row.item === item &&
    meeting.entries[row.line]?.text.includes(row.quote));
  if (!match) return null;
  const timestamp = clock(meeting.entries[match.line].second);
  const button = el("button", timestamp, "button ghost small source-time");
  button.type = "button";
  button.setAttribute("aria-label", t("সূত্র দেখুন") + " · " + timestamp);
  button.addEventListener("click", () => {
    toggleResultTab(true);
    const row = $("transcript").children[match.line];
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
    row?.querySelector("[data-audio-seek]")?.click();
  });
  return button;
}

function renderResult(meeting) {
  const notes = meetingNotes(meeting.notes);
  list("summary", notes?.summary, t("সারাংশ নেই।"));
  list("decisions", notes?.decisions, t("স্পষ্ট কোনো সিদ্ধান্ত পাওয়া যায়নি।"));
  notes.decisions.forEach((item, index) => {
    const button = sourceButton(meeting, notes, "decision", item);
    if (button) $("decisions").children[index].append(button);
  });
  const tasks = notes?.tasks?.map((task) => {
    const card = el("div", "", "task");
    const meta = el("small", `${t("দায়িত্বে")} · ${task.owner || t("উল্লেখ নেই")} · ${t(TASK_STATES[task.state])} · `);
    const deadline = el("button", t("Deadline") + " · " + (dateLabel(task.deadline) || t("তারিখ বাছুন")), "deadline-link");
    deadline.type = "button";
    deadline.disabled = tasksInProgress.has(meeting.id);
    deadline.addEventListener("click", () => {
      $("edit-notes").click();
      const editor = [...$("edit-task-list").children].find((row) => row.dataset.taskId === task.id);
      const trigger = editor?.querySelector(".date-picker summary");
      trigger?.click();
      trigger?.focus();
    });
    meta.append(deadline);
    card.append(el("div", task.task), meta);
    const calendar = calendarLink(task);
    if (calendar) card.append(calendar);
    const button = sourceButton(meeting, notes, "task", task.task);
    if (button) card.append(button);
    return card;
  });
  $("tasks").replaceChildren(...(tasks?.length ? tasks : [el("p", t("কোনো করণীয় পাওয়া যায়নি।"), "missing")]));
  const rows = meeting.entries.map(({ second, source, text }, index) => {
    const row = el("div", "", "transcript-row");
    row.tabIndex = -1;
    const edit = el("button", t("Edit line"), "button ghost small transcript-edit");
    edit.type = "button";
    edit.dataset.editTranscript = String(index);
    edit.disabled = tasksInProgress.has(meeting.id);
    const time = el("time");
    const timestamp = clock(second);
    if (meeting.count) {
      const seek = el("button", timestamp, "transcript-seek");
      seek.type = "button";
      seek.dataset.audioSeek = String(second);
      seek.setAttribute("aria-label", t("Seek to {time}").replace("{time}", timestamp));
      time.append(seek);
    } else time.textContent = timestamp;
    row.append(time, el("strong", labelFor(source)), el("p", text), edit);
    return row;
  });
  $("transcript").replaceChildren(...(rows.length ? rows : [el("p", t("অডিওতে পাঠযোগ্য কথা পাওয়া যায়নি।"), "missing")]));
  toggleResultTab(meeting.status !== "done" || transcriptOpen, false);
}

function toggleResultTab(showTranscript, remember = true) {
  if (remember) transcriptOpen = showTranscript;
  for (const tab of ["notes", "transcript"]) {
    const active = (tab === "transcript") === showTranscript;
    $(tab + "-panel").hidden = !active;
    $(tab + "-tab").classList.toggle("selected", active);
    $(tab + "-tab").setAttribute("aria-pressed", String(active));
  }
}
$("transcript-tab").addEventListener("click", () => toggleResultTab(true));
$("notes-tab").addEventListener("click", () => toggleResultTab(false));

function renderMeeting(meeting) {
  current = meeting;
  showPlayback(meeting);
  $("empty").hidden = Boolean(meeting);
  $("detail").hidden = !meeting;
  if (!meeting) return;

  const done = meeting.status === "done";
  const recording = meeting.status === "recording";
  const progress = tasksInProgress.get(meeting.id);
  const failure = failures.get(meeting.id);
  const partial = !done && meeting.entries.length > 0;
  $("meeting-title").textContent = meeting.title || meeting.source;
  $("meeting-participants").hidden = !meeting.participants;
  $("meeting-participants").textContent = meeting.participants ? t("অংশগ্রহণকারী") + ": " + meeting.participants : "";
  $("edit-meeting").disabled = recording || Boolean(progress);
  $("draft-notes").hidden = !done || !meeting.entries.length;
  $("draft-notes").disabled = Boolean(progress);
  $("reprocess").hidden = !done;
  $("reprocess").disabled = !meeting.count || Boolean(progress);
  $("meeting-meta").textContent = (meeting.title ? meeting.source + " · " : "") + formatDate(meeting.start) + (meeting.duration ? " · " + clock(meeting.duration) : "");
  $("meeting-status").textContent = progress ? t("বিশ্লেষণ চলছে") : t(statuses[meeting.status]);
  $("meeting-status").classList.toggle("recording", recording);
  $("analysis-status").classList.toggle("is-processing", Boolean(progress));
  $("warning").textContent = t(meeting.warning ?? "");
  $("warning").hidden = !meeting.warning;
  $("share-notes").hidden = !done;
  $("edit-notes").hidden = !done;
  $("edit-notes").disabled = Boolean(progress);
  $("export-options").hidden = !(done || partial);
  $("download").hidden = !(done || partial);
  $("delete").disabled = recording || Boolean(progress);
  $("analysis-controls").hidden = (done && !meeting.basicNotes) || recording;
  $("analyze").disabled = Boolean(progress) || (!meeting.count && !(meeting.basicNotes && meeting.entries.length));
  $("analyze").textContent = meeting.basicNotes ? t("Retry AI notes") : failure || partial ? t("বিশ্লেষণ আবার চালান") : t("নোট তৈরি করুন");
  const hint = partial ? t("এ পর্যন্ত তৈরি ট্রান্সক্রিপ্ট দেখা ও ডাউনলোড করা যাবে।") : "";
  const emptyAudio = !done && !recording && !meeting.count ? t("বিশ্লেষণ করার মতো অডিও সংরক্ষিত নেই।") : "";
  const info = progress ?? failure ?? (meeting.basicNotes ? t("Transcript highlights only. AI decisions and action items are pending.") : emptyAudio || hint);
  setStatus("analysis-status", t(info), Boolean(failure && !progress));
  $("result").hidden = !(done || partial);
  $("notes-tab").hidden = !done;
  if (done || partial) renderResult(meeting);
}

const rangeTrigger = $("recording-range").querySelector("summary");
const sourceFilter = $("recording-source");
const resetRange = dateRangePicker($("recording-range"), (from, to) => {
  recordingRange = [from, to];
  filtersChanged();
});

function renderFilterChips() {
  const [from, to] = recordingRange;
  const chips = [];
  function chip(label, clear) {
    const control = el("button", "", "recording-chip");
    control.type = "button";
    control.setAttribute("aria-label", t("ফিল্টার সরান") + " · " + label);
    const cross = el("span", "×");
    cross.setAttribute("aria-hidden", "true");
    control.append(document.createTextNode(label), cross);
    control.addEventListener("click", clear);
    return control;
  }
  if (from) {
    const range = from === to ? dateLabel(from) : dateLabel(from) + " – " + dateLabel(to);
    chips.push(chip(range, () => {
      recordingRange = ["", ""];
      resetRange();
      filtersChanged();
      rangeTrigger.focus();
    }));
  }
  if (sourceFilter.value) chips.push(chip(sourceFilter.value, () => {
    sourceFilter.value = "";
    filtersChanged();
    sourceFilter.focus();
  }));
  $("recording-chips").replaceChildren(...chips);
  $("recording-active").hidden = !chips.length;
  rangeTrigger.parentElement.classList.toggle("has-filter", Boolean(from));
  sourceFilter.classList.toggle("has-filter", Boolean(sourceFilter.value));
}

function filtersChanged() {
  renderFilterChips();
  void refresh();
}
sourceFilter.addEventListener("change", filtersChanged);
$("clear-recording-filters").addEventListener("click", () => {
  recordingRange = ["", ""];
  sourceFilter.value = "";
  resetRange();
  filtersChanged();
  rangeTrigger.focus();
});
$("recording-search").addEventListener("input", () => void refresh());

async function refresh() {
  const seq = ++renderSequence;
  const meetings = (await listMeetings()).sort((a, b) => b.start - a.start);
  if (seq !== renderSequence) return;
  if (!meetings.some((meeting) => meeting.id === selected)) selected = meetings[0]?.id ?? null;
  renderLibrary(meetings);
  renderMeeting(meetings.find((meeting) => meeting.id === selected));
}

async function approveProviders(meeting) {
  const config = await settings();
  const addGroq = (config.groqKey || config.groqBackupKey) && !meeting.allowGroq;
  const addGemini = geminiKeys(config).length && meeting.allowGemini === false;
  const addOpenRouter = config.openRouterKey && !meeting.allowOpenRouter;
  if (addGroq || addGemini || addOpenRouter) {
    const services = [addGemini && "Gemini", addOpenRouter && "OpenRouter", addGroq && "Groq"].filter(Boolean).join(" / ");
    if (confirm(t("Does everyone consent to sending audio or the transcript to {services}?").replace("{services}", services))) {
      if (addOpenRouter) meeting.allowOpenRouter = true;
      if (addGroq) meeting.allowGroq = true;
      if (addGemini) meeting.allowGemini = true;
      await saveMeeting(meeting);
    }
  }
}

async function runAnalysis(id, rebuild = false, automatic = false) {
  if (!id || tasksInProgress.has(id)) return;
  failures.delete(id);
  tasksInProgress.set(id, t("অডিও বিশ্লেষণের জন্য প্রস্তুত হচ্ছে…"));
  await refresh();
  try {
    await meetingLock(id, async (lock) => {
      if (!lock) throw new Error(t("অন্য ট্যাবে এই রেকর্ডিংয়ের বিশ্লেষণ চলছে।"));
      const meeting = await getMeeting(id);
      if (!meeting || (rebuild ? meeting.status !== "done" : meeting.status !== "ready" && !meeting.basicNotes)) return;
      if (!automatic) await approveProviders(meeting);
      await analyze(meeting, (message) => {
        tasksInProgress.set(id, message);
        if (selected === id) setStatus("analysis-status", t(message));
      }, { rebuild });
    });
  } catch (error) {
    failures.set(id, t(error.message));
  } finally {
    tasksInProgress.delete(id);
    await refresh();
  }
}
$("analyze").addEventListener("click", () => void runAnalysis(selected));
$("reprocess").addEventListener("click", () => {
  if (confirm(t("Send the saved audio to an approved AI provider to regenerate the transcript and notes?"))) {
    void runAnalysis(selected, true);
  }
});

let editingId;
$("edit-meeting").addEventListener("click", () => {
  if (!current) return;
  editingId = current.id;
  $("meeting-name-input").value = current.title ?? "";
  $("participants-input").value = current.participants ?? "";
  setStatus("edit-status", "");
  $("edit-dialog").showModal();
});
$("edit-form").addEventListener("submit", async (event) => {
  if (event.submitter?.formMethod === "dialog") return;
  event.preventDefault();
  const id = editingId;
  const title = $("meeting-name-input").value.trim();
  const participants = $("participants-input").value.trim();
  try {
    await meetingLock(id, async (lock) => {
      if (!lock) throw new Error(t("অন্য ট্যাবে এই রেকর্ডিংয়ের বিশ্লেষণ চলছে।"));
      const meeting = await getMeeting(id);
      if (!meeting || meeting.status === "recording") throw new Error(t("ব্রাউজারে তথ্য সংরক্ষণ করা যায়নি।"));
      await saveMeeting({ ...meeting, title, participants,
        titleEdited: meeting.titleEdited || title !== (meeting.title ?? ""),
        participantsEdited: meeting.participantsEdited || participants !== (meeting.participants ?? ""),
      });
    });
    $("edit-dialog").close();
    await refresh();
  } catch (error) {
    setStatus("edit-status", t(error.message), true);
  }
});

$("delete").addEventListener("click", async () => {
  if (!current || !confirm(t("Delete this meeting and its audio? With Supabase sync, this also removes the meeting and any saved audio from synced devices."))) return;
  const id = current.id;
  try {
    await meetingLock(id, async (lock) => {
      if (!lock) throw new Error(t("বিশ্লেষণ শেষ হলে রেকর্ডিং মুছুন।"));
      const meeting = await getMeeting(id);
      if (meeting?.status === "recording") throw new Error(t("রেকর্ডিং শেষ হলে মুছতে পারবেন।"));
      await deleteMeeting(id);
    });
    await selectMeeting(null, false);
  } catch (error) {
    setStatus("analysis-status", t(error.message), true);
  }
});

bindEditors(() => current, refresh);
const showPlayback = bindPlayback(() => current);

function exportNotes(meeting, includeTranscript, fields = ["summary", "decisions", "tasks"]) {
  const locale = meeting.outputLanguage ?? "bn";
  const text = (key) => t(key, locale);
  const notes = meeting.notes ? meetingNotes(meeting.notes) : null;
  const doc = [meeting.source + " · " + text("মিটিং নোট"), formatDate(meeting.start, locale)];
  if (meeting.title) doc.unshift(meeting.title);
  if (meeting.participants) doc.push(text("অংশগ্রহণকারী") + ": " + meeting.participants);
  if (meeting.basicNotes && fields.some((field) => ["summary", "decisions", "tasks"].includes(field))) doc.push("", text("Transcript highlights only. AI decisions and action items are pending."));
  if (notes) {
    if (fields.includes("summary")) doc.push("", text("সারাংশ"), ...(notes.summary.length ? notes.summary.map((item) => "• " + item) : [text("সারাংশ নেই।")]));
    if (fields.includes("decisions")) doc.push("", text("সিদ্ধান্ত"), ...(notes.decisions.length ? notes.decisions.map((item) => "• " + item) : [text("স্পষ্ট কোনো সিদ্ধান্ত পাওয়া যায়নি।")]));
    if (fields.includes("tasks")) doc.push("", text("করণীয়"), ...(notes.tasks.length ? notes.tasks.map((item) =>
      `• ${item.task} | ${text("দায়িত্বে")}: ${item.owner || text("উল্লেখ নেই")} | ${text("সময়সীমা")}: ${item.deadline || text("উল্লেখ নেই")} | ${text(TASK_STATES[item.state])}`) : [text("কোনো করণীয় পাওয়া যায়নি।")]));
  }
  if (includeTranscript) {
    doc.push("", text(notes ? "ট্রান্সক্রিপ্ট" : "ট্রান্সক্রিপ্ট (আংশিক)"));
    for (const row of meeting.entries) doc.push(`[${clock(row.second, locale)}] ${labelFor(row.source, locale)} — ${row.text}`);
  }
  return doc;
}

let draft;
let draftBusy = false;
const draftDialog = $("draft-dialog");
const draftSnapshot = (meeting) => JSON.stringify([meeting.notes, meeting.entries, meeting.outputLanguage]);
$("draft-notes").addEventListener("click", () => {
  if (current?.status !== "done" || !current.entries.length) return;
  draft = { id: current.id };
  $("draft-compare").hidden = $("draft-apply").hidden = $("draft-replace-hint").hidden = true;
  $("draft-status").textContent = "";
  draftDialog.showModal();
});
$("draft-generate").addEventListener("click", async () => {
  if (draftBusy) return;
  const target = draft;
  const template = $("draft-template").value;
  $("draft-compare").hidden = $("draft-apply").hidden = $("draft-replace-hint").hidden = true;
  draftBusy = $("draft-generate").disabled = true;
  try {
    await meetingLock(target.id, async (lock) => {
      if (!lock) throw new Error(t("This meeting is busy. Try again."));
      const meeting = await getMeeting(target.id);
      if (meeting?.status !== "done" || !meeting.entries.length) throw new Error(t("This action is no longer available."));
      await approveProviders(meeting);
      target.before = draftSnapshot(meeting);
      target.notes = await draftMeetingNotes(meeting, template, (message) => {
        if (target === draft) $("draft-status").textContent = t(message);
      });
      if (target !== draft || !draftDialog.open) return;
      $("draft-before").textContent = exportNotes(meeting, false).join("\n");
      $("draft-after").textContent = exportNotes({ ...meeting, notes: target.notes, basicNotes: false }, false).join("\n");
      $("draft-status").textContent = "";
      $("draft-compare").hidden = $("draft-apply").hidden = $("draft-replace-hint").hidden = false;
    });
  } catch (error) {
    if (target === draft) $("draft-status").textContent = t(error.message);
  } finally { draftBusy = $("draft-generate").disabled = false; }
});
$("draft-apply").addEventListener("click", async () => {
  const target = draft;
  if (!target?.notes || draftBusy) return;
  draftBusy = $("draft-apply").disabled = $("draft-generate").disabled = true;
  try {
    await meetingLock(target.id, async (lock) => {
      if (!lock) throw new Error(t("This meeting is busy. Try again."));
      const meeting = await getMeeting(target.id);
      if (!meeting || target.before !== draftSnapshot(meeting)) {
        throw new Error(t("মিটিং বদলেছে। আবার খসড়া তৈরি করুন।"));
      }
      await saveMeeting({ ...meeting, notes: { ...target.notes, manual: true }, basicNotes: false });
    });
    draftDialog.close();
    await refresh();
  } catch (error) { $("draft-status").textContent = t(error.message); }
  finally { draftBusy = $("draft-apply").disabled = $("draft-generate").disabled = false; }
});

let shareMeeting;
function refreshShare() {
  const sections = [...$("share-sections").querySelectorAll("input:checked")].map((box) => box.value);
  $("share-text").value = sections.length ? exportNotes(shareMeeting, sections.includes("transcript"), sections).join("\n") : "";
  $("copy-notes").disabled = !sections.length;
  $("system-share").hidden = !sections.length || typeof navigator.share !== "function" ||
    navigator.canShare?.({ text: $("share-text").value }) === false;
  setStatus("share-status", "");
}
$("share-sections").addEventListener("change", refreshShare);
$("share-notes").addEventListener("click", () => {
  if (current?.status !== "done" || !current.notes) return;
  shareMeeting = current;
  for (const box of $("share-sections").querySelectorAll("input")) box.checked = box.defaultChecked;
  refreshShare();
  $("share-dialog").showModal();
});
$("copy-notes").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("share-text").value);
    setStatus("share-status", t("নোট কপি হয়েছে।"));
  } catch {
    $("share-text").focus();
    $("share-text").select();
    setStatus("share-status", t("কপি হয়নি। লেখাটি নির্বাচন করে কপি করুন।"), true);
  }
});
$("system-share").addEventListener("click", async () => {
  try {
    await navigator.share({ text: $("share-text").value });
  } catch (error) {
    if (error.name !== "AbortError") setStatus("share-status", t("শেয়ার করা যায়নি। নোট কপি করে পাঠান।"), true);
  }
});

function downloadFile(contents, extension, type) {
  if (!current) return;
  const url = URL.createObjectURL(new Blob(contents, { type }));
  const link = Object.assign(document.createElement("a"), {
    href: url,
    download: `meetingbrief-${new Date(current.start).toISOString().slice(0, 10)}.${extension}`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

$("download").addEventListener("click", () => {
  if (current) downloadFile(["\ufeff", exportNotes(current, true).join("\r\n")], "txt", "text/plain;charset=utf-8");
});
$("export-markdown").addEventListener("click", () => {
  if (!current) return;
  const locale = current.outputLanguage ?? "bn";
  const headings = new Set(["সারাংশ", "সিদ্ধান্ত", "করণীয়", "ট্রান্সক্রিপ্ট", "ট্রান্সক্রিপ্ট (আংশিক)"].map((key) => t(key, locale)));
  const markdown = exportNotes(current, true).map((line, i) => {
    const safe = line.replace(/[\\`*_{}\[\]<>]/g, (char) => "\\" + char);
    if (!i) return "# " + safe;
    if (headings.has(line)) return "## " + safe;
    return safe.replace(/^• /, "- ");
  });
  downloadFile([markdown.join("\n")], "md", "text/markdown;charset=utf-8");
});
$("export-pdf").addEventListener("click", () => {
  if (current) window.open("report.html?meeting=" + encodeURIComponent(current.id), "_blank", "noopener");
});

const menus = [...document.querySelectorAll(".studio-menu")];
document.addEventListener("click", (event) => {
  for (const menu of menus) {
    if (menu.open && (!menu.contains(event.target) || event.target.closest(".studio-menu-body button"))) menu.open = false;
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    for (const menu of menus) {
      if (!menu.open) continue;
      const focus = menu.contains(document.activeElement);
      menu.open = false;
      if (focus) menu.querySelector("summary").focus();
    }
  }
  if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey ||
      event.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
  const search = $("recording-search");
  if (search.disabled) return;
  event.preventDefault();
  search.focus();
});

onChange(() => void refresh());
document.addEventListener("meetingbrief:synced", () => void refresh());
document.addEventListener("meetingbrief:restored", () => void refresh());
window.addEventListener("popstate", () => {
  selected = new URL(location.href).searchParams.get("meeting");
  transcriptOpen = false;
  void refresh();
});

async function applyLanguage(locale) {
  localize(locale);
  $("recording-range").open = false;
  renderFilterChips();
  $("language").value = language;
  await Promise.all([displaySettings(), updateMic(), refresh()]);
}

$("language").addEventListener("change", async () => {
  const locale = $("language").value;
  await chrome.storage.local.set({ language: locale });
  await applyLanguage(locale);
});
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes.language && changes.language.newValue !== language) {
    void applyLanguage(changes.language.newValue);
  }
});

async function init() {
  localize((await settings()).language);
  $("release-link").textContent = "Release notes · " + chrome.runtime.getManifest().version;
  $("recording-range").open = false;
  renderFilterChips();
  $("language").value = language;
  await callWorker("recover");
  const [config, mic] = await Promise.all([displaySettings(), updateMic()]);
  if ((!geminiKeys(config).length && !config.openRouterKey && !config.groqKey && !config.groqBackupKey) || !mic) toggleSettings(true);
  await refresh();
  if (params.get("edit") === "notes" && params.get("meeting") === selected && current?.status === "done") $("edit-notes").click();
  if (params.has("analyze") && params.get("meeting") === selected) {
    const id = selected;
    await selectMeeting(id, false);
    await runAnalysis(id, false, true);
  }
}
void init().catch((error) => {
  $("empty").replaceChildren(el("p", t(error.message), "notice"));
});
