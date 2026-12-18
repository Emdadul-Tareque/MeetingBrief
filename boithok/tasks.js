import { dateLabel, datePicker } from "./date-picker.js";
import { calendarLink, connectCalendar, syncActionDates } from "./action-calendar.js";
import { getMeeting, listMeetings, meetingLock, onChange, saveMeeting } from "./db.js";
import { localize, language, t } from "./i18n.js";
import { meetingNotes, deadlineDay, localDay, TASK_STATES } from "./meeting-content.js";
import { settings } from "./shared.js";

const $ = (id) => document.getElementById(id);
let data = [];
let eligible = [];
let saving = false;
let editing;
let renderVersion = 0;
const outstanding = new Set();
function text(tag, value, css) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (css) node.className = css;
  return node;
}

function render() {
  const query = $("task-search").value.trim().toLocaleLowerCase();
  const state = $("task-state").value;
  const today = localDay();
  const due = $("tracker-due").value;
  const dueState = (task) => {
    const deadline = deadlineDay(task.deadline);
    if (task.state === "done" || !deadline) return "";
    return deadline === today ? "today" : deadline < today ? "late" : "";
  };
  const rows = data.filter(({ task, title }) => (state === "all" || task.state === state) &&
    (due === "all" || dueState(task) === due) &&
    [task.task, task.owner, task.deadline, title].some((value) => value.toLocaleLowerCase().includes(query)));
  const number = (n) => new Intl.NumberFormat(language === "bn" ? "bn-BD" : "en").format(n);
  for (const button of document.querySelectorAll(".tracker-metrics button")) {
    const filter = button.dataset.state;
    button.querySelector("strong").textContent = number(filter === "all" ? data.length : data.filter(({ task }) => task.state === filter).length);
    button.setAttribute("aria-pressed", String(filter === state));
  }
  $("add-action").disabled = !eligible.length;
  $("tracker-due-count").textContent = t("{today} due today · {late} overdue")
    .replace("{today}", number(data.filter(({ task }) => dueState(task) === "today").length))
    .replace("{late}", number(data.filter(({ task }) => dueState(task) === "late").length));
  const finished = data.filter(({ task }) => task.state === "done").length;
  $("tracker-count").textContent = t("{done} of {total} completed").replace("{done}", number(finished)).replace("{total}", number(data.length));
  $("tracker-results").replaceChildren(...(rows.length ? rows.map((row) => card(row, dueState(row.task))) : [
    text("p", t(data.length ? "No actions match these filters." : eligible.length ? "No action items yet." : "Create meeting notes to add an action item."), "empty-actions"),
  ]));
}

function card({ meetingId, task, title }, due) {
  const article = text("article", "", "tracker-action");
  const detail = text("div", "");
  const meta = text("p", t("Owner") + " · " + (task.owner || "—"), "tracker-meta");
  const deadline = text("button", t("Deadline") + " · " + (dateLabel(task.deadline) || t("তারিখ বাছুন")), "deadline-link");
  deadline.type = "button";
  deadline.addEventListener("click", () => openAction({ meetingId, task }, true));
  meta.append(deadline);
  detail.append(text("h2", task.task), meta);
  const link = text("a", title);
  link.href = "dashboard.html?meeting=" + encodeURIComponent(meetingId) + "&edit=notes";
  detail.append(link);
  const calendar = calendarLink(task);
  if (calendar) detail.append(calendar);
  if (due) detail.append(text("span", t(due === "today" ? "আজ" : "সময় পেরিয়েছে"), "tracker-due-tag " + due));
  const select = document.createElement("select");
  select.className = "tracker-state-pill";
  select.dataset.tone = task.state;
  select.setAttribute("aria-label", t("Status") + " · " + task.task);
  for (const [value, title] of Object.entries(TASK_STATES)) select.add(new Option(t(title), value));
  select.value = task.state;
  select.disabled = outstanding.has(meetingId);
  select.addEventListener("change", () => {
    const state = select.value;
    void changeAction(meetingId, (notes) => { findAction(notes, task.id).state = state; });
  });
  const remove = text("button", t("করণীয় মুছুন"), "button ghost tracker-delete");
  remove.type = "button";
  remove.disabled = outstanding.has(meetingId);
  remove.setAttribute("aria-label", t("করণীয় মুছুন") + " · " + task.task);
  remove.addEventListener("click", () => {
    if (!confirm(t("এই করণীয়টি মুছে ফেলবেন?"))) return;
    void changeAction(meetingId, (notes) => {
      notes.tasks.splice(notes.tasks.indexOf(findAction(notes, task.id)), 1);
    }, t("করণীয় মুছে ফেলা হয়েছে।"), $("task-search"));
  });
  const controls = text("div", "", "tracker-controls");
  const edit = text("button", t("করণীয় সম্পাদনা করুন"), "button ghost");
  edit.type = "button";
  edit.disabled = outstanding.has(meetingId);
  edit.addEventListener("click", () => openAction({ meetingId, task }));
  const menu = text("details", "", "tracker-menu");
  const trigger = text("summary", "⋯", "tracker-menu-trigger");
  trigger.setAttribute("aria-label", t("করণীয়ের অপশন") + " · " + task.task);
  const actions = text("div", "", "tracker-row-actions");
  actions.append(edit, remove);
  menu.append(trigger, actions);
  controls.append(select, menu);
  article.append(detail, controls);
  return article;
}

function findAction(notes, id) {
  const task = notes.tasks.find((row) => row.id === id);
  if (!task) throw new Error("This action is no longer available.");
  return task;
}

async function changeAction(meetingId, mutate, message = "", focus) {
  try {
    await updateMeeting(meetingId, mutate);
    $("tracker-status").textContent = message;
    focus?.focus();
  } catch (error) { $("tracker-status").textContent = t(error.message); }
}

async function updateMeeting(meetingId, mutate) {
  if (outstanding.has(meetingId)) throw new Error("This meeting is busy. Try again.");
  outstanding.add(meetingId);
  try {
    return await meetingLock(meetingId, async (lock) => {
      if (!lock) throw new Error("This meeting is busy. Try again.");
      const meeting = await getMeeting(meetingId);
      if (meeting?.status !== "done") throw new Error("This action is no longer available.");
      const notes = meetingNotes(meeting.notes);
      const before = notes.tasks.map((task) => ({ ...task }));
      mutate(notes);
      notes.manual = true;
      await saveMeeting({ ...meeting, notes });
      try { await syncActionDates(meetingId, before, notes.tasks); }
      catch (error) { return error; }
    });
  } finally {
    outstanding.delete(meetingId);
    await refresh();
  }
}

$("tracker-results").addEventListener("click", (event) => {
  for (const menu of $("tracker-results").querySelectorAll(".tracker-menu[open]")) {
    if (!menu.contains(event.target) || event.target.closest(".tracker-row-actions button")) menu.open = false;
  }
});
document.addEventListener("click", (event) => {
  if (!event.target.closest("#tracker-results")) {
    document.querySelectorAll(".tracker-menu[open]").forEach((menu) => { menu.open = false; });
  }
});
$("tracker-results").addEventListener("keydown", (event) => {
  const menu = event.target.closest(".tracker-menu[open]");
  if (event.key !== "Escape" || !menu) return;
  event.preventDefault();
  menu.open = false;
  menu.querySelector("summary").focus();
});

const dialog = $("action-dialog");
const deadlineInput = $("action-deadline");
const syncPicker = datePicker(deadlineInput);
const calendarButton = $("connect-calendar");
async function displayCalendarConnection() {
  const { actionCalendarConnected } = await chrome.storage.local.get({ actionCalendarConnected: false });
  calendarButton.dataset.connected = String(actionCalendarConnected);
  calendarButton.textContent = t(actionCalendarConnected ? "Google Calendar সংযোগ বন্ধ করুন" : "Google Calendar সংযোগ করুন");
}
calendarButton.addEventListener("click", async () => {
  calendarButton.disabled = true;
  try {
    if (calendarButton.dataset.connected === "true") {
      await chrome.storage.local.set({ actionCalendarConnected: false });
    } else {
      await connectCalendar();
    }
    await displayCalendarConnection();
    $("tracker-status").textContent = "";
  } catch (error) { $("tracker-status").textContent = t(error.message); }
  finally { calendarButton.disabled = false; }
});
function openAction(item, showDate = false) {
  editing = item;
  $("save-action").textContent = t(item ? "সংরক্ষণ করুন" : "করণীয় যোগ করুন");
  $("action-dialog-title").textContent = t(item ? "করণীয় সম্পাদনা করুন" : "করণীয় যোগ করুন");
  $("action-form").reset();
  $("action-error").textContent = "";
  $("action-meeting").replaceChildren(...eligible.map((meeting) => new Option(meeting.title || meeting.source, meeting.id)));
  $("action-meeting").disabled = Boolean(item);
  if (item) {
    $("action-meeting").value = item.meetingId;
    $("action-text").value = item.task.task;
    $("action-owner").value = item.task.owner;
    $("action-deadline").value = item.task.deadline;
  }
  deadlineInput.nextElementSibling.open = false;
  syncPicker();
  dialog.showModal();
  if (showDate) {
    const trigger = deadlineInput.nextElementSibling.querySelector("summary");
    trigger.parentElement.open = true;
    trigger.focus();
  }
}
$("add-action").addEventListener("click", () => openAction());
$("close-action").addEventListener("click", () => { if (!saving) dialog.close(); });
$("cancel-action").addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
$("action-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const task = $("action-text").value.trim();
  if (saving || !task) {
    if (!task) $("action-error").textContent = t("করণীয় কাজ লিখুন।");
    return;
  }
  const owner = $("action-owner").value.trim();
  const deadline = $("action-deadline").value.trim();
  const edited = editing;
  saving = $("save-action").disabled = $("cancel-action").disabled = true;
  try {
    const calendarError = await updateMeeting($("action-meeting").value, (notes) => {
      if (edited) {
        const previous = findAction(notes, edited.task.id);
        if (["task", "owner", "deadline"].some((field) => previous[field] !== edited.task[field])) {
          throw new Error(t("কাজটি বদলেছে। আবার খুলুন।"));
        }
        Object.assign(previous, { task, owner, deadline });
      } else notes.tasks.unshift({ id: crypto.randomUUID(), task, owner, deadline, state: "open" });
    });
    if (!edited) {
      $("task-search").value = "";
      $("task-state").value = "all";
      $("tracker-due").value = "all";
    }
    render();
    dialog.close();
    $("tracker-status").textContent = calendarError ? t("কাজ সেভ হয়েছে। Google Calendar আপডেট হয়নি।") : t(edited ? "করণীয় সেভ হয়েছে।" : "করণীয় যোগ হয়েছে।");
  } catch (error) { $("action-error").textContent = t(error.message); }
  finally { saving = $("save-action").disabled = $("cancel-action").disabled = false; }
});

async function refresh() {
  const request = ++renderVersion;
  try {
    const meetings = await listMeetings();
    if (request !== renderVersion) return;
    eligible = meetings.filter((meeting) => meeting.status === "done").sort((a, b) => b.start - a.start);
    data = eligible.flatMap((meeting) => meetingNotes(meeting.notes).tasks
      .filter((task) => task.task)
      .map((task) => ({ task, meetingId: meeting.id, title: meeting.title || meeting.source })));
    render();
  } catch { $("tracker-status").textContent = t("Could not load action items."); }
}

for (const button of document.querySelectorAll(".tracker-metrics button")) {
  button.addEventListener("click", () => { $("task-state").value = button.dataset.state; render(); });
}
$("task-search").addEventListener("input", render);
$("tracker-due").addEventListener("change", render);
$("task-reminders").addEventListener("change", async () => {
  const control = $("task-reminders");
  try {
    await chrome.storage.local.set({ actionReminders: control.checked });
  } catch (error) {
    control.checked = !control.checked;
    $("tracker-status").textContent = t(error.message);
  }
});
$("task-state").addEventListener("change", render);
onChange(() => void refresh());
window.addEventListener("focus", () => void refresh());
void settings().then((config) => {
  localize(config.language);
  syncPicker();
  void displayCalendarConnection();
  void chrome.storage.local.get({ actionReminders: false }).then(({ actionReminders }) => { $("task-reminders").checked = actionReminders; });
  return refresh();
});
