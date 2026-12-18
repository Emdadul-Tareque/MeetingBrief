import { usagePayload } from "./cloud-data.js";
const DB = "meetingbrief-api-usage";
const updates = new BroadcastChannel(DB);
let connection;

function open() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      if (!oldVersion) {
        for (const name of ["requests", "runs"]) {
          const store = request.result.createObjectStore(name, { keyPath: "id" });
          store.createIndex("started", "started");
        }
      }
      if (oldVersion < 2) {
        const queue = request.result.createObjectStore("cloudQueue", { keyPath: "id" });
        for (const kind of ["requests", "runs"]) {
          const records = request.transaction.objectStore(kind).openCursor();
          records.onsuccess = () => {
            const cursor = records.result;
            if (!cursor) return;
            const payload = usagePayload(kind, cursor.value);
            if (payload) queue.put({ id: payload.id, kind, payload });
            cursor.continue();
          };
        }
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

async function write(store, row) {
  try {
    const db = await open();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction([store, "cloudQueue"], "readwrite");
      transaction.objectStore(store).put(row);
      const payload = usagePayload(store, row);
      if (payload) transaction.objectStore("cloudQueue").put({ id: payload.id, kind: store, payload });
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    updates.postMessage("change");
  } catch {
    // Usage telemetry must never stop a recording or an analysis.
    console.warn("MeetingBrief could not save API usage metadata.");
  }
}

export async function keyFingerprint(provider, key) {
  const input = new TextEncoder().encode(provider + "\0" + key);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return Array.from(bytes.subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function trackRequest({ provider, key, model, stage, trace }, operation) {
  let fingerprint;
  try { fingerprint = await keyFingerprint(provider, key); }
  catch { return operation(() => {}); }
  const row = {
    id: crypto.randomUUID(), provider, fingerprint, model, stage, started: Date.now(),
    outcome: "pending", runId: trace?.runId, track: trace?.track, part: trace?.part,
  };
  await write("requests", row);
  try {
    const result = await operation((status) => { row.http = status; });
    row.outcome = "ok";
    return result;
  } catch (error) {
    row.outcome = "failed";
    throw error;
  } finally {
    row.finished = Date.now();
    await write("requests", row);
  }
}

export async function trackAnalysis(meeting, kind, operation) {
  const row = {
    id: crypto.randomUUID(), meetingId: meeting.id, meetingStart: meeting.start,
    source: meeting.source, kind, started: Date.now(), outcome: "pending",
  };
  await write("runs", row);
  try {
    const mode = await operation({ runId: row.id });
    row.outcome = mode === "highlights" ? "partial" : "ok";
    return mode;
  } catch (error) {
    row.outcome = "failed";
    throw error;
  } finally {
    row.finished = Date.now();
    await write("runs", row);
  }
}

export async function readUsage(since) {
  const db = await open();
  const tx = db.transaction(["requests", "runs"], "readonly");
  const read = (name) => new Promise((resolve, reject) => {
    const index = tx.objectStore(name).index("started");
    const request = name === "requests" ? index.getAll(IDBKeyRange.lowerBound(since)) : index.getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const [requests, runs] = await Promise.all([read("requests"), read("runs")]);
  return { requests, runs };
}

export function onUsageChange(callback) {
  updates.addEventListener("message", callback);
}

export async function pendingUsage(limit = 50) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction("cloudQueue").objectStore("cloudQueue").getAll(undefined, limit);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function clearPendingUsage(rows) {
  const db = await open();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("cloudQueue", "readwrite");
    for (const { id } of rows) tx.objectStore("cloudQueue").delete(id);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
}

export async function importCloudUsage(rows) {
  const db = await open();
  let imported = false;
  await new Promise((resolve, reject) => {
    const tx = db.transaction(["requests", "runs"], "readwrite");
    for (const { id, kind, payload } of rows) {
      if (id !== payload?.id || !["requests", "runs"].includes(kind)) continue;
      const row = usagePayload(kind, payload);
      if (!row) continue;
      const store = tx.objectStore(kind);
      const old = store.getKey(id);
      old.onsuccess = () => {
        if (old.result !== undefined) return;
        store.add(row);
        imported = true;
      };
    }
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
  if (imported) updates.postMessage("change");
}
