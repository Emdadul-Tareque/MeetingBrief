export const TASK_STATES = { open: "Open", doing: "In progress", done: "Completed" };

export function taskRecord(value, index) {
  return {
    id: typeof value?.id === "string" && /^[\w-]{1,80}$/.test(value.id) ? value.id : "legacy-" + index,
    task: typeof value?.task === "string" ? value.task : "",
    owner: typeof value?.owner === "string" ? value.owner : "",
    deadline: typeof value?.deadline === "string" ? value.deadline : "",
    state: Object.hasOwn(TASK_STATES, value?.state) ? value.state : "open",
  };
}

export function meetingNotes(notes) {
  return {
    summary: Array.isArray(notes?.summary) ? notes.summary.filter((row) => typeof row === "string") : [],
    decisions: Array.isArray(notes?.decisions) ? notes.decisions.filter((row) => typeof row === "string") : [],
    tasks: Array.isArray(notes?.tasks) ? notes.tasks.map(taskRecord) : [],
    ...(Array.isArray(notes?.evidence) && { evidence: notes.evidence.filter((row) => row &&
      ["decision", "task"].includes(row.kind) && typeof row.item === "string" &&
      Number.isSafeInteger(row.line) && row.line >= 0 && typeof row.quote === "string" && row.quote.trim())
      .slice(0, 150).map(({ kind, item, line, quote }) => ({ kind, item: item.slice(0, 5000), line, quote: quote.slice(0, 300) })) }),
    ...(notes?.manual === true && { manual: true }),
  };
}

// Calendar dates are local. Interpret ISO dates and ISO datetimes only.
export function deadlineDay(deadline) {
  const day = /^\d{4}-\d{2}-\d{2}(?:$|T)/.exec(deadline ?? "")?.[0].slice(0, 10);
  if (!day) return "";
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day ? day : "";
}

export function localDay(now = new Date()) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}
