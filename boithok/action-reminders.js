import { listMeetings } from "./db.js";
import { deadlineDay, localDay, meetingNotes } from "./meeting-content.js";

const ALARM = "meetingbrief-actions";

async function configure(enabled) {
  if (enabled) {
    if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 60 });
  } else {
    await chrome.alarms.clear(ALARM);
    await chrome.notifications.clear(ALARM);
  }
}

const load = async () => configure((await chrome.storage.local.get({ actionReminders: false })).actionReminders);
const report = (error) => console.error("Action reminder:", error.message);

async function remind() {
  const today = localDay();
  const config = await chrome.storage.local.get({ actionReminders: false, actionReminderDay: "", language: "en" });
  if (!config.actionReminders || config.actionReminderDay === today) return;
  const meetings = await listMeetings();
  const due = meetings.flatMap((meeting) => meetingNotes(meeting.notes).tasks)
    .filter((task) => task.state !== "done" && deadlineDay(task.deadline) && deadlineDay(task.deadline) <= today);
  if (!due.length) return;
  if (!(await chrome.storage.local.get({ actionReminders: false })).actionReminders) return;
  const bangla = config.language === "bn";
  await chrome.notifications.create(ALARM, {
    type: "basic", iconUrl: chrome.runtime.getURL("icons/128.png"), title: "MeetingBrief",
    message: bangla ? "আজকের বা সময় পেরিয়ে যাওয়া করণীয় দেখুন।" : "Review action items due today or overdue.",
  });
  await chrome.storage.local.set({ actionReminderDay: today });
}

if (chrome.alarms && chrome.notifications) {
  chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) void remind().catch(report); });
  chrome.runtime.onInstalled.addListener(() => void load().catch(report));
  chrome.runtime.onStartup.addListener(() => void load().catch(report));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.actionReminders) void load().catch(report);
  });
  chrome.notifications.onClicked.addListener((id) => {
    if (id !== ALARM) return;
    void chrome.tabs.create({ url: chrome.runtime.getURL("tasks.html") }).catch(report);
  });
}
