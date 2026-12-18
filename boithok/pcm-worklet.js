const OUTPUT_RATE = 16_000;
const CHUNK_SAMPLES = OUTPUT_RATE * 15;

class MeetingPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.allocate();
    this.phase = 0;
    this.samples = 0;
    this.micSum = 0;
    this.tabSum = 0;
    this.stopped = false;
    this.port.onmessage = () => {
      this.stopped = true;
      this.flush();
      this.port.postMessage({ type: "done" });
    };
  }

  allocate() {
    this.mic = new Int16Array(CHUNK_SAMPLES);
    this.tab = new Int16Array(CHUNK_SAMPLES);
    this.position = 0;
    this.micPeak = 0;
    this.tabPeak = 0;
  }

  flush() {
    if (!this.position) return;
    const mic = this.position === CHUNK_SAMPLES ? this.mic : this.mic.slice(0, this.position);
    const tab = this.position === CHUNK_SAMPLES ? this.tab : this.tab.slice(0, this.position);
    this.port.postMessage({ type: "chunk", mic, tab, micPeak: this.micPeak, tabPeak: this.tabPeak }, [mic.buffer, tab.buffer]);
    this.allocate();
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    const near = inputs[0];
    const far = inputs[1];
    const frames = outputs[0][0].length;
    for (let i = 0; i < frames; i++) {
      this.micSum += near[0]?.[i] ?? 0;
      const left = far[0]?.[i] ?? 0;
      this.tabSum += (left + (far[1]?.[i] ?? left)) / 2;
      this.samples++;
      this.phase += OUTPUT_RATE;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      const mic = Math.round(Math.max(-1, Math.min(1, this.micSum / this.samples)) * 32767);
      const tab = Math.round(Math.max(-1, Math.min(1, this.tabSum / this.samples)) * 32767);
      this.mic[this.position] = mic;
      this.tab[this.position] = tab;
      this.micPeak = Math.max(this.micPeak, Math.abs(mic));
      this.tabPeak = Math.max(this.tabPeak, Math.abs(tab));
      this.position++;
      this.samples = 0;
      this.micSum = 0;
      this.tabSum = 0;
      if (this.position === CHUNK_SAMPLES) this.flush();
    }
    return true;
  }
}

registerProcessor("boithok-pcm", MeetingPCM);
