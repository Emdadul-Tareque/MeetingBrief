import "./action-reminders.js";
import { geminiKeys } from "./gemini-keys.js";
import { settings, sourceFor } from "./shared.js";
import { countChunks, listMeetings, saveMeeting } from "./db.js";

import { readWhatsAppCallName } from "./whatsapp-call.js";

const RECORDER = "recorder.html";
let queue = Promise.resolve();

function contexts() {
  return chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [chrome.runtime.getURL(RECORDER)] });
}

async function recorder(type, data = {}) {
  const answer = await chrome.runtime.sendMessage({ target: "recorder", type, ...data });
  if (!answer?.ok) throw new Error(answer?.error ?? "অডিও রেকর্ডার থেকে সাড়া পাওয়া যায়নি।");
  return answer.value;
}

async function dashboard(id, analyze = false, focus = true) {
  const url = new URL(chrome.runtime.getURL("dashboard.html"));
  if (id) url.searchParams.set("meeting", id);
  if (analyze) url.searchParams.set("analyze", "1");
  const extensionTabs = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
  const tabs = extensionTabs.filter((context) => context.documentUrl?.startsWith(chrome.runtime.getURL("dashboard.html")));
  const existing = id
    ? tabs.find((tab) => new URL(tab.documentUrl).searchParams.get("meeting") === id)
    : tabs[0];
  if (existing) {
    await chrome.tabs.update(existing.tabId, { ...(analyze && { url: url.href }), ...(focus && { active: true }) });
    if (focus) await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: url.href, active: focus });
  }
}

async function badge(active) {
  await chrome.action.setBadgeBackgroundColor({ color: "#a73643" });
  await chrome.action.setBadgeText({ text: active ? "REC" : "" });
}

async function current() {
  return (await contexts()).length ? recorder("status") : null;
}

async function discardRecorder() {
  if ((await contexts()).length) await chrome.offscreen.closeDocument();
}

async function recoverInterrupted() {
  if (await current()) return;
  for (const meeting of await listMeetings()) {
    if (meeting.status !== "recording") continue;
    meeting.count = await countChunks(meeting.id);
    meeting.status = "ready";
    meeting.warning = "রেকর্ডিং মাঝপথে বন্ধ হয়েছে। যতটুকু সংরক্ষিত হয়েছে, সেটুকু ব্যবহার করা যাবে।";
    await saveMeeting(meeting);
  }
  await badge(false);
}

async function whatsappParticipants(tabId) {
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: readWhatsAppCallName,
    });
    return typeof injection?.result === "string" ? injection.result : "";
  } catch {
    // The call surface may be in a separate window or no longer available.
    return "";
  }
}

async function handle(message) {
  switch (message.type) {
    case "status":
      return current();
    case "dashboard":
      await dashboard(message.id);
      return;
    case "recover":
      await recoverInterrupted();
      return;
    case "start": {
      if (!message.consent) throw new Error("রেকর্ডিংয়ের আগে সবার সম্মতি নিশ্চিত করুন।");
      if (await current()) throw new Error("আগের রেকর্ডিংটি আগে শেষ করুন।");
      const config = await settings();
      if (!geminiKeys(config).length && !(config.openRouterKey || config.groqKey || config.groqBackupKey)) throw new Error("Add an authorized AI key in Settings.");
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const source = sourceFor(tab?.url);
      if (!source || !tab?.id) throw new Error("Google Meet বা WhatsApp Web-এর কলের ট্যাব খুলুন।");
      if (!(await contexts()).length) {
        await chrome.offscreen.createDocument({
          url: RECORDER,
          reasons: ["USER_MEDIA"],
          justification: "Capture the authorized meeting tab and microphone while the extension popup is closed.",
        });
      }
      try {
        const participants = source === "WhatsApp Web" ? await whatsappParticipants(tab.id) : "";
        const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
        const result = await recorder("start", { streamId, source, participants, micId: config.micId, allowGemini: Boolean(geminiKeys(config).length), allowOpenRouter: Boolean(config.openRouterKey), allowGroq: Boolean(config.groqKey || config.groqBackupKey) });
        await badge(true);
        return result;
      } catch (error) {
        await discardRecorder();
        if (/invoked|activeTab|captur(e|ing)/i.test(error.message)) {
          throw new Error("Chrome কলের ট্যাব ধরতে পারেনি। কলের ট্যাবে এক্সটেনশন আইকন থেকে আবার শুরু করুন।");
        }
        throw error;
      }
    }
    case "stop": {
      if (!(await current())) throw new Error("এখন কোনো রেকর্ডিং চলছে না।");
      const meeting = await recorder("stop");
      await finish(meeting?.id, true);
      return meeting;
    }
    case "ended":
      await finish(message.id, false);
      return;
    default:
      throw new Error("অজানা এক্সটেনশন অনুরোধ।");
  }
}

async function finish(id, open) {
  const active = await current();
  if (active) return;
  await discardRecorder();
  await badge(false);
  if (id) await dashboard(id, true, open);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== "worker" || sender.id !== chrome.runtime.id) return false;
  const task = queue.then(() => handle(message));
  queue = task.catch(() => {});
  task.then((value) => reply({ ok: true, value }), (error) => reply({ ok: false, error: error.message }));
  return true;
});
