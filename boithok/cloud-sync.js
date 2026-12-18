import { applyCloudMeeting, getCloudState, getMeeting, listCloudState, listMeetingIds, meetingLock, saveCloudState } from "./db.js";
import { clearPendingUsage, importCloudUsage, pendingUsage } from "./usage-log.js";
import { cloudApi, cloudLock, cloudSettings, syncSession } from "./supabase.js";
import { meetingPayload, syncedMeeting } from "./cloud-data.js";

const clean = (row) => ({ id: row.id, revision: row.revision, dirty: false, deleted: row.deleted });
const locallyDeleted = (meeting, state) => !meeting && state?.deleted;

async function useRemote(row, local, state) {
  if (row.deleted) return applyCloudMeeting(clean(row), null, state);
  return applyCloudMeeting(clean(row), syncedMeeting(row.id, row.payload, local), state);
}

async function markConflict(row, state) {
  await saveCloudState({
    ...state, id: row.id,
    conflict: { revision: row.revision, deleted: row.deleted, title: row.payload?.title, updatedAt: row.updated_at },
  }, state);
}

async function push(api, meeting, state, remoteVersion = state?.revision ?? 0, writeId = state?.writeId ?? crypto.randomUUID()) {
  const deleted = !meeting;
  const payload = deleted ? null : meetingPayload(meeting);
  // Persist a stable mutation ID before sending. A retry after a lost response is idempotent.
  const queued = { ...state, id: meeting?.id ?? state.id, writeId, revision: remoteVersion, dirty: true, deleted, conflict: undefined };
  if (!(await saveCloudState(queued, state))) return;
  const result = await api.commit({
    p_id: queued.id, p_expected: remoteVersion, p_write_id: writeId, p_deleted: deleted, p_payload: payload,
  });
  if (result?.ok && result.row) await saveCloudState(clean(result.row), queued);
  else if (result?.row) await markConflict(result.row, queued);
  else throw new Error("Cloud revision unavailable. Local changes remain queued.");
}

async function reconcile(api, id, remote) {
  const [meeting, state] = await Promise.all([getMeeting(id), getCloudState(id)]);
  if (meeting?.status === "recording") return;
  if (!remote) {
    if (meeting) await push(api, meeting, state, 0);
    return;
  }
  if (state?.writeId && state.writeId === remote.write_id) {
    await saveCloudState(clean(remote), state);
    return;
  }
  if (state?.conflict?.revision === remote.revision) return;
  if (state?.revision === remote.revision) {
    if (state.dirty) await push(api, meeting, state);
    return;
  }

  // If both devices made the same change, no resolution is necessary.
  if (remote.deleted && locallyDeleted(meeting, state)) {
    await saveCloudState(clean(remote), state);
    return;
  }
  const row = remote.deleted ? remote : await api.readMeeting(id);
  if (!row) throw new Error("Cloud revision unavailable. Local changes remain queued.");
  if (meeting && !row.deleted && JSON.stringify(meetingPayload(meeting)) === JSON.stringify(meetingPayload(row.payload))) {
    await saveCloudState(clean(row), state);
    return;
  }
  const unsynced = state ? state.dirty : Boolean(meeting);
  if (unsynced) await markConflict(row, state);
  else await useRemote(row, meeting, state);
}

async function usageSync(api, lastCursor) {
  for (let batch = await pendingUsage(); batch.length; batch = await pendingUsage()) {
    await api.uploadUsage(batch);
    await clearPendingUsage(batch);
  }
  const after = lastCursor ? new Date(Date.parse(lastCursor) - 120_000).toISOString() : null;
  let latest = lastCursor;
  for (let offset = 0;; offset += 100) {
    const rows = await api.listUsage(after, offset);
    await importCloudUsage(rows);
    for (const row of rows) {
      if (Number.isFinite(Date.parse(row.created_at)) && (!latest || Date.parse(row.created_at) > Date.parse(latest))) latest = row.created_at;
    }
    if (rows.length < 100) break;
  }
  if (latest !== lastCursor) await chrome.storage.local.set({ supabaseUsageCursor: latest });
}

async function withCloud(callback) {
  const { supabaseConfig, supabaseSession, supabaseBinding, supabaseUsageCursor } = await cloudSettings();
  if (!supabaseSession || !supabaseConfig) return null;
  if (supabaseBinding?.origin !== supabaseConfig.origin || supabaseBinding.userId !== supabaseSession.userId) {
    throw new Error("This Chrome profile is linked to a different Supabase account or project.");
  }
  const session = await syncSession(supabaseConfig, supabaseSession);
  return callback(cloudApi(supabaseConfig, session), supabaseUsageCursor);
}

export const syncCloud = () => cloudLock(() => withCloud(async (api, cursor) => {
  const [remoteRows, local, state] = await Promise.all([api.listMeetings(), listMeetingIds(), listCloudState()]);
  const remote = new Map(remoteRows.map((row) => [row.id, row]));
  const ids = new Set([...remote.keys(), ...local, ...state.map(({ id }) => id)]);
  for (const id of ids) {
    await meetingLock(id, (lock) => lock ? reconcile(api, id, remote.get(id)) : undefined);
  }
  await usageSync(api, cursor);
  await chrome.storage.local.set({ supabaseLastSync: Date.now() });
  return true;
}));

export function resolveConflict(id, revision, keepLocal) {
  return cloudLock(() => withCloud((api) => meetingLock(id, async (lock) => {
    if (!lock) throw new Error("This meeting is busy. Try again.");
    const [state, meeting, remote] = await Promise.all([getCloudState(id), getMeeting(id), api.readMeeting(id)]);
    if (!state?.conflict || state.conflict.revision !== revision) return;
    if (!remote || remote.revision !== revision) {
      if (remote) await markConflict(remote, state);
      throw new Error("The cloud copy changed again. Review the new revision.");
    }
    if (keepLocal) await push(api, meeting, state, revision, crypto.randomUUID());
    else await useRemote(remote, meeting, state);
  })));
}
