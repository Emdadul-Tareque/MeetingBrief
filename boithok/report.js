import { getMeeting } from "./db.js";
import { localize, t } from "./i18n.js";
import { clock, settings } from "./shared.js";
import { meetingNotes, TASK_STATES } from "./meeting-content.js";

const $ = (id) => document.getElementById(id);
const node = (tag, content, css) => Object.assign(document.createElement(tag), { textContent: content, className: css || "" });

async function init() {
  localize((await settings()).language);
  const id = new URL(location.href).searchParams.get("meeting");
  const meeting = id ? await getMeeting(id) : null;
  if (!meeting) {
    $("report").append(node("p", t("Meeting not found.")));
    return;
  }
  const locale = meeting.outputLanguage ?? "bn";
  const l = (key) => t(key, locale);
  const title = meeting.title || meeting.source;
  const report = $("report");
  report.lang = locale;
  document.title = title + " · MeetingBrief";
  const date = new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en", { dateStyle: "medium", timeStyle: "short" }).format(meeting.start);
  report.append(node("p", "MeetingBrief", "report-brand"), node("h1", title), node("p", meeting.source + " · " + date, "report-meta"));
  if (meeting.participants) report.append(node("p", l("অংশগ্রহণকারী") + ": " + meeting.participants, "report-meta"));
  if (meeting.basicNotes) report.append(node("p", l("Transcript highlights only. AI decisions and action items are pending.")));
  const notes = meetingNotes(meeting.notes);
  for (const [heading, rows] of [
    ["সারাংশ", notes.summary], ["সিদ্ধান্ত", notes.decisions], ["করণীয়", notes.tasks.map((task) =>
      [task.task, task.owner && l("Owner") + ": " + task.owner, task.deadline && l("Deadline") + ": " + task.deadline, l(TASK_STATES[task.state])]
        .filter(Boolean).join(" · "))],
  ]) {
    if (!rows.length) continue;
    const section = node("section", "");
    const list = node("ul", "");
    list.append(...rows.map((line) => node("li", line)));
    section.append(node("h2", l(heading)), list);
    report.append(section);
  }
  const include = $("report-with-transcript");
  include.checked = !meeting.notes;
  include.disabled = !meeting.entries.length;
  const transcript = node("section", "");
  transcript.hidden = !include.checked || include.disabled;
  if (!include.disabled) {
    transcript.append(node("h2", l("ট্রান্সক্রিপ্ট")), ...meeting.entries.map(({ second, source, text }) =>
      node("p", `[${clock(second, locale)}] ${l(source === "mic" ? "আমি" : "অপরপক্ষ (ট্যাব)")} — ${text}`, "report-entry")));
    report.append(transcript);
    include.addEventListener("change", () => { transcript.hidden = !include.checked; });
  }
  $("print-report").disabled = false;
  $("print-report").addEventListener("click", () => window.print());
}
void init().catch(() => { $("report").textContent = t("Could not load meeting."); });
