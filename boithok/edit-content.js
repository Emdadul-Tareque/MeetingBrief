import { datePicker } from "./date-picker.js";
import { syncActionDates } from "./action-calendar.js";
import { getMeeting, meetingLock, saveMeeting } from "./db.js";
import { meetingNotes, TASK_STATES } from "./meeting-content.js";
import { t } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const lines = (value) => value.split("\n").map((line) => line.trim()).filter(Boolean);
const button = (title, className = "button ghost small") =>
  Object.assign(document.createElement("button"), { type: "button", className, textContent: t(title) });

function taskField(text, field, value, choices) {
  const label = document.createElement("label");
  label.append(t(text));
  const input = document.createElement(choices ? "select" : "input");
  input.name = field;
  if (choices) for (const [state, title] of Object.entries(choices)) input.add(new Option(t(title), state));
  else input.maxLength = field === "task" ? 5000 : 500;
  input.value = value;
  label.append(input);
  if (field === "deadline") datePicker(input);
  return label;
}

function taskEditor(task) {
  const row = document.createElement("div");
  row.className = "task-editor-row";
  row.dataset.taskId = task.id;
  const remove = button("Remove action");
  remove.addEventListener("click", () => row.remove());
  row.append(
    taskField("Action", "task", task.task), taskField("Owner", "owner", task.owner),
    taskField("Deadline", "deadline", task.deadline), taskField("Status", "state", task.state, TASK_STATES), remove,
  );
  return row;
}

export function bindEditors(getCurrent, refresh) {
  let target;
  let transcript;
  const notesForm = $("notes-edit-form");
  const transcriptForm = $("transcript-edit-form");

  $("edit-notes").addEventListener("click", () => {
    const meeting = getCurrent();
    if (meeting?.status !== "done") return;
    const notes = meetingNotes(meeting.notes);
    target = { id: meeting.id, before: JSON.stringify(notes) };
    $("edit-summary").value = notes.summary.join("\n");
    $("edit-decisions").value = notes.decisions.join("\n");
    $("edit-task-list").replaceChildren(...notes.tasks.map(taskEditor));
    $("notes-edit-status").textContent = "";
    $("notes-edit-dialog").showModal();
  });
  $("add-action").addEventListener("click", () => {
    const row = taskEditor({ id: crypto.randomUUID(), task: "", owner: "", deadline: "", state: "open" });
    $("edit-task-list").append(row);
    row.querySelector("input").focus();
  });
  notesForm.addEventListener("submit", (event) => {
    if (event.submitter?.formMethod === "dialog") return;
    event.preventDefault();
    const { id, before } = target;
    const after = {
      summary: lines($("edit-summary").value),
      decisions: lines($("edit-decisions").value),
      tasks: [...$("edit-task-list").children].map((row) => {
        const value = (name) => row.querySelector(`[name="${name}"]`).value.trim();
        return { id: row.dataset.taskId, task: value("task"), owner: value("owner"), deadline: value("deadline"), state: value("state") };
      }).filter((row) => row.task),
      manual: true,
    };
    void saveEdit({
      id, form: notesForm, dialog: $("notes-edit-dialog"), status: $("notes-edit-status"), refresh,
      update: (meeting) => {
        if (JSON.stringify(meetingNotes(meeting.notes)) !== before) return null;
        return { ...meeting, notes: meetingNotes({ ...after, evidence: meeting.notes?.evidence }), basicNotes: false };
      },
    });
  });

  $("transcript").addEventListener("click", (event) => {
    const choice = event.target.closest("[data-edit-transcript]");
    const meeting = getCurrent();
    if (!choice || !meeting || meeting.status === "recording") return;
    const index = Number(choice.dataset.editTranscript);
    const row = meeting.entries[index];
    if (!row) return;
    transcript = { id: meeting.id, index, before: JSON.stringify(row) };
    $("edit-transcript-text").value = row.text;
    $("transcript-edit-status").textContent = "";
    $("transcript-edit-dialog").showModal();
  });
  transcriptForm.addEventListener("submit", (event) => {
    if (event.submitter?.formMethod === "dialog") return;
    event.preventDefault();
    const { id, index, before } = transcript;
    const text = $("edit-transcript-text").value.trim();
    if (!text) {
      $("transcript-edit-status").textContent = t("Enter the corrected transcript text.");
      return;
    }
    void saveEdit({
      id, form: transcriptForm, dialog: $("transcript-edit-dialog"), status: $("transcript-edit-status"), refresh,
      update: (meeting) => {
        if (JSON.stringify(meeting.entries[index]) !== before) return null;
        const entries = [...meeting.entries];
        entries[index] = { ...entries[index], text };
        return { ...meeting, entries };
      },
    });
  });
}

async function saveEdit({ id, form, dialog, status, refresh, update }) {
  const save = form.querySelector('button[type="submit"]');
  if (save.disabled) return;
  save.disabled = true;
  try {
    const calendarError = await meetingLock(id, async (lock) => {
      if (!lock) throw new Error("This meeting is busy. Try again.");
      const meeting = await getMeeting(id);
      const changed = meeting && update(meeting);
      if (!changed) throw new Error("This meeting changed. Reopen the editor and try again.");
      await saveMeeting(changed);
      if (form.id === "notes-edit-form") {
        try { await syncActionDates(id, meetingNotes(meeting.notes).tasks, meetingNotes(changed.notes).tasks); }
        catch (error) { return error; }
      }
    });
    dialog.close();
    await refresh();
    if (calendarError) $("analysis-status").textContent = t("কাজ সেভ হয়েছে। Google Calendar আপডেট হয়নি।");
  } catch (error) {
    status.textContent = t(error.message);
  } finally {
    save.disabled = false;
  }
}
