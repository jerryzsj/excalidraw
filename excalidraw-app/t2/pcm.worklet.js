// The graph is silent. Return only the selected input's mono samples.
class LocalDictation extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = new Int16Array(16000 * 30);
    this.length = 0;
    this.port.onmessage = () => this.finish();
  }

  finish() {
    if (this.recording) {
      const audio = this.recording.slice(0, this.length);
      this.recording = null;
      this.port.postMessage(audio.buffer, [audio.buffer]);
    }
  }

  process(inputs) {
    if (!this.recording) {
      return false;
    }
    const input = inputs[0]?.[0];
    if (input) {
      for (const sample of input) {
        this.recording[this.length++] = Math.round(
          Math.max(-1, Math.min(1, sample)) * 32767,
        );
        if (this.length === this.recording.length) {
          this.finish();
          return false;
        }
      }
    }
    return true;
  }
}

registerProcessor("t2-local-dictation", LocalDictation);
