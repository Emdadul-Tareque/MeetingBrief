import { countChunks, saveChunk, saveMeeting } from "./db.js";
import { RATE } from "./shared.js";

let active;

function state() {
  if (!active) return null;
  const levels = active.meters.map((meter) => {
    meter.getFloatTimeDomainData(active.meterBuffer);
    return Math.min(1, Math.max(...active.meterBuffer.map(Math.abs)) * 2);
  });
  return { id: active.meeting.id, source: active.meeting.source, start: active.meeting.start, levels };
}

async function start({ streamId, micId, source, participants, allowGemini, allowOpenRouter, allowGroq }) {
  if (active) throw new Error("আগের রেকর্ডিংটি এখনো চলছে।");
  let mic, tab, context;
  try {
    // A visible extension page grants this origin access before the offscreen page opens the mic.
    const permissions = await navigator.permissions.query({ name: "microphone" });
    if (permissions.state !== "granted") throw new Error("আগে সেটিংসে মাইক্রোফোনের অনুমতি দিন।");
    try {
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1, ...(micId && { deviceId: { exact: micId } }) },
      });
    } catch {
      throw new Error("মাইক্রোফোন চালু হয়নি। সেটিংসে অনুমতি ও ইনপুট ডিভাইস পরীক্ষা করুন।");
    }
    try {
      tab = await navigator.mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
        video: false,
      });
    } catch {
      throw new Error("কলের ট্যাবের অডিও চালু হয়নি। কলের ট্যাবে গিয়ে আবার চেষ্টা করুন।");
    }
    context = new AudioContext();
    await context.audioWorklet.addModule(chrome.runtime.getURL("pcm-worklet.js"));
    const processor = new AudioWorkletNode(context, "boithok-pcm", { numberOfInputs: 2, outputChannelCount: [1] });
    const micNode = context.createMediaStreamSource(mic);
    const tabNode = context.createMediaStreamSource(tab);
    // Chrome normally mutes a captured tab. Route its original audio back to the speakers.
    tabNode.connect(context.destination);
    const meeting = { id: crypto.randomUUID(), source, allowGemini, allowOpenRouter, allowGroq, status: "recording", start: Date.now(), count: 0, duration: 0, entries: [], progress: {} };
    if (participants) meeting.participants = participants;
    await saveMeeting(meeting);
    const meters = [micNode, tabNode].map((node) => {
      const meter = context.createAnalyser();
      meter.fftSize = 256;
      node.connect(meter);
      return meter;
    });
    const capture = active = { mic, tab, context, processor, meeting, writes: Promise.resolve(), samples: 0,
      meters, meterBuffer: new Float32Array(256) };
    processor.port.onmessage = ({ data }) => receive(capture, data);
    micNode.connect(processor, 0, 0);
    tabNode.connect(processor, 0, 1);
    processor.connect(context.destination);
    await context.resume();
    const stopOnEnd = (warning) => () => endUnexpectedly(capture, warning);
    tab.getAudioTracks()[0].addEventListener("ended", stopOnEnd("কলের ট্যাবের অডিও বন্ধ হওয়ায় রেকর্ডিং শেষ হয়েছে।"));
    mic.getAudioTracks()[0].addEventListener("ended", stopOnEnd("মাইক্রোফোন বিচ্ছিন্ন হওয়ায় রেকর্ডিং শেষ হয়েছে।"));
    processor.addEventListener("processorerror", stopOnEnd("অডিও রেকর্ডারে সমস্যা হওয়ায় রেকর্ডিং শেষ হয়েছে।"));
    return state();
  } catch (error) {
    active = null;
    for (const stream of [mic, tab]) stream?.getTracks().forEach((track) => track.stop());
    await context?.close();
    throw error;
  }
}

function receive(capture, data) {
  if (data.type === "done") {
    capture.flushed?.();
    return;
  }
  const { meeting, samples } = capture;
  const index = meeting.count++;
  capture.samples += data.mic.length;
  const chunk = { ...data, meeting: meeting.id, index, offset: samples / RATE };
  delete chunk.type;
  capture.writes = capture.writes
    .then(() => saveChunk(chunk))
    .catch(() => {
      capture.failed = true;
      endUnexpectedly(capture, "কিছু অডিও সংরক্ষণ করা যায়নি। ডিস্কে খালি জায়গা পরীক্ষা করুন।");
    });
}

function endUnexpectedly(capture, warning) {
  if (active !== capture || capture.stopping) return;
  void stop(warning).then((meeting) =>
    chrome.runtime.sendMessage({ target: "worker", type: "ended", id: meeting?.id })).catch(console.error);
}

function stop(warning = "") {
  const capture = active;
  if (!capture) return null;
  capture.stopping ??= finalize(capture, warning);
  return capture.stopping;
}

async function finalize(capture, warning) {
  const { processor, mic, tab, context, meeting } = capture;
  let flushTimer;
  try {
    try {
      await new Promise((resolve) => {
        capture.flushed = resolve;
        flushTimer = setTimeout(resolve, 1000);
        processor.port.postMessage("flush");
      });
      await capture.writes;
    } finally {
      clearTimeout(flushTimer);
      for (const stream of [mic, tab]) stream.getTracks().forEach((track) => track.stop());
      await context.close();
    }
    meeting.count = await countChunks(meeting.id);
    meeting.duration = capture.samples / RATE;
    meeting.status = "ready";
    meeting.warning = capture.failed ? "কিছু অডিও সংরক্ষণ করা যায়নি।" : warning;
    await saveMeeting(meeting);
    return meeting;
  } finally {
    active = null;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== "recorder" || sender.id !== chrome.runtime.id) return false;
  const task = message.type === "start" ? () => start(message) : message.type === "stop" ? () => stop() : state;
  Promise.resolve().then(task).then(
    (value) => reply({ ok: true, value }),
    (error) => reply({ ok: false, error: error.message }),
  );
  return true;
});
