const DB_NAME = "boithok";
const listeners = new BroadcastChannel(DB_NAME);
let dbPromise;
const localChanges = new EventTarget();

function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      if (!oldVersion) {
        request.result.createObjectStore("meetings", { keyPath: "id" });
        request.result.createObjectStore("chunks", { keyPath: ["meeting", "index"] });
      }
      if (oldVersion < 2) request.result.createObjectStore("cloud", { keyPath: "id" });
    };
    request.onsuccess = () => {
      const connection = request.result;
      connection.onversionchange = () => { connection.close(); dbPromise = undefined; };
      resolve(connection);
    };
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function transaction(stores, mode, action) {
  const connection = await db();
  return new Promise((resolve, reject) => {
    const tx = connection.transaction(stores, mode);
    let request;
    try {
      request = action(tx);
    } catch (error) {
      tx.abort();
      reject(error);
    }
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = () => reject(tx.error ?? new Error("ব্রাউজারে তথ্য সংরক্ষণ করা যায়নি।"));
  });
}

export const meetingLock = (id, action) => navigator.locks.request("boithok-" + id, { ifAvailable: true }, action);
export const onChange = (callback) => listeners.addEventListener("message", (event) => callback(event.data));
export const onLocalMeetingChange = (callback) => localChanges.addEventListener("change", callback);
const changed = (id, local = true) => {
  listeners.postMessage({ id, local });
  localChanges.dispatchEvent(new CustomEvent("change", { detail: { id, local } }));
};

function queueChange(tx, id, deleted = false) {
  const store = tx.objectStore("cloud");
  const request = store.get(id);
  request.onsuccess = () => store.put({
    ...request.result, id, dirty: true, deleted, writeId: crypto.randomUUID(),
  });
}

export const listCloudState = () => transaction(["cloud"], "readonly", (tx) => tx.objectStore("cloud").getAll());
export const getCloudState = (id) => transaction(["cloud"], "readonly", (tx) => tx.objectStore("cloud").get(id));
const sameCloudState = (a, b) => a?.writeId === b?.writeId && a?.revision === b?.revision && a?.dirty === b?.dirty;

export async function saveCloudState(state, expected) {
  let saved = false;
  await transaction(["cloud"], "readwrite", (tx) => {
    const store = tx.objectStore("cloud");
    const request = store.get(state.id);
    request.onsuccess = () => {
      if (!sameCloudState(request.result, expected)) return;
      store.put(state);
      saved = true;
    };
  });
  return saved;
}

// Applying a cloud revision changes the local cache without scheduling another upload.
export async function applyCloudMeeting(state, meeting, expected) {
  let applied = false;
  await transaction(["meetings", "chunks", "cloud"], "readwrite", (tx) => {
    const store = tx.objectStore("meetings");
    const cloud = tx.objectStore("cloud");
    const request = cloud.get(state.id);
    request.onsuccess = () => {
      if (!sameCloudState(request.result, expected)) return;
      const local = store.get(state.id);
      local.onsuccess = () => {
        if (local.result?.status === "recording") return;
        if (meeting) store.put(meeting);
        else {
          store.delete(state.id);
          tx.objectStore("chunks").delete(chunkRange(state.id));
        }
        cloud.put(state);
        applied = true;
      };
    };
  });
  if (applied) changed(state.id, false);
}

export const getMeeting = (id) => transaction(["meetings"], "readonly", (tx) => tx.objectStore("meetings").get(id));
export const listMeetingIds = () => transaction(["meetings"], "readonly", (tx) => tx.objectStore("meetings").getAllKeys());
export const listMeetings = () => transaction(["meetings"], "readonly", (tx) => tx.objectStore("meetings").getAll());

export async function saveMeeting(meeting) {
  await transaction(["meetings", "cloud"], "readwrite", (tx) => {
    tx.objectStore("meetings").put(meeting);
    if (meeting.status !== "recording") queueChange(tx, meeting.id);
  });
  changed(meeting.id);
}

export function saveChunk(chunk) {
  return transaction(["chunks"], "readwrite", (tx) => tx.objectStore("chunks").put(chunk));
}

const chunkRange = (id, first = 0, last = Number.MAX_SAFE_INTEGER) => IDBKeyRange.bound([id, first], [id, last]);

export const getChunks = (id, first, last, limit) => transaction(["chunks"], "readonly", (tx) => {
  const store = tx.objectStore("chunks");
  const range = chunkRange(id, first, last);
  return limit === undefined ? store.getAll(range) : store.getAll(range, limit);
});

export const countChunks = (id) => transaction(["chunks"], "readonly", (tx) =>
  tx.objectStore("chunks").count(chunkRange(id)));

export async function deleteMeeting(id) {
  await transaction(["meetings", "chunks", "cloud"], "readwrite", (tx) => {
    tx.objectStore("meetings").delete(id);
    tx.objectStore("chunks").delete(chunkRange(id));
    queueChange(tx, id, true);
  });
  changed(id);
}

// One transaction makes restore atomic and preserves existing IDs, even across tabs.
export async function restoreMeetings(records) {
  const restored = [];
  await transaction(["meetings", "chunks", "cloud"], "readwrite", (tx) => {
    const meetings = tx.objectStore("meetings");
    const chunks = tx.objectStore("chunks");
    for (const { meeting, audio } of records) {
      const lookup = meetings.getKey(meeting.id);
      lookup.onsuccess = () => {
        if (lookup.result !== undefined) return;
        meetings.add(meeting);
        queueChange(tx, meeting.id);
        for (const chunk of audio) chunks.add(chunk);
        restored.push(meeting.id);
      };
    }
  });
  for (const id of restored) changed(id);
  return restored.length;
}
