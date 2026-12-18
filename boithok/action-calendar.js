import { deadlineDay } from "./meeting-content.js";
import { t } from "./i18n.js";

const scope = "https://www.googleapis.com/auth/calendar.events.owned";
const eventsUrl = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

function eventFields(task) {
  const day = deadlineDay(task.deadline);
  if (!day || !task.task.trim()) return null;
  const next = new Date(day + "T00:00:00Z");
  next.setUTCDate(next.getUTCDate() + 1);
  return {
    summary: task.task,
    description: task.owner ? t("Owner") + " · " + task.owner : "",
    start: { date: day },
    end: { date: next.toISOString().slice(0, 10) },
  };
}

export function calendarLink(task) {
  const event = eventFields(task);
  if (!event) return null;
  const url = new URL("https://calendar.google.com/calendar/render");
  url.search = new URLSearchParams({
    action: "TEMPLATE",
    text: event.summary,
    details: event.description,
    dates: (event.start.date + "/" + event.end.date).replaceAll("-", ""),
  });
  const link = document.createElement("a");
  link.href = url.href;
  link.className = "button ghost small";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = t("Google Calendar-এ যোগ করুন");
  return link;
}

async function calendarToken(interactive) {
  if (!chrome.runtime.getManifest?.().oauth2?.client_id) throw new Error("Calendar OAuth client setup required.");
  const result = await chrome.identity.getAuthToken({ interactive, scopes: [scope], enableGranularPermissions: true });
  if (!result.token || (result.grantedScopes && !result.grantedScopes.includes(scope))) {
    throw new Error("Google Calendar permission required.");
  }
  return result.token;
}

export async function connectCalendar() {
  await calendarToken(true);
  await chrome.storage.local.set({ actionCalendarConnected: true });
}

async function request(token, method, path, body) {
  const response = await fetch(eventsUrl + path, {
    method, redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 401) await chrome.identity.removeCachedAuthToken({ token });
  return response;
}

export async function syncActionDates(meetingId, before, after) {
  const { actionCalendarConnected } = await chrome.storage.local.get({ actionCalendarConnected: false });
  if (!actionCalendarConnected) return;
  const old = new Map(before.map((task) => [task.id, JSON.stringify(eventFields(task))]));
  const changed = after.map((task) => ({ task, event: eventFields(task) })).filter(({ task, event }) =>
    event && task.state !== "done" && JSON.stringify(event) !== old.get(task.id));
  if (!changed.length) return;
  const token = await calendarToken(false);
  for (const { task, event } of changed) {
    const bytes = new TextEncoder().encode(JSON.stringify([meetingId, task.id]));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const id = "mb" + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    let response = await request(token, "PATCH", "/" + id, event);
    if (response.status === 404) {
      response = await request(token, "POST", "", {
        ...event, id, reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 1440 }] },
      });
      if (response.status === 409) response = await request(token, "PATCH", "/" + id, event);
    }
    if (!response.ok) throw new Error("Google Calendar HTTP " + response.status);
  }
}
