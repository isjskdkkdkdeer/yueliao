// AudioWorklet global scope. Always silent on its output: remote audio
// playback belongs to the calling SDK, never to the speech caption tap.
class CaptionCapture extends AudioWorkletProcessor {
  block = new Float32Array(4096);
  offset = 0;

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    let read = 0;
    while (read < samples.length) {
      const count = Math.min(samples.length - read, this.block.length - this.offset);
      this.block.set(samples.subarray(read, read + count), this.offset);
      this.offset += count;
      read += count;
      if (this.offset === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(4096);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("yueliao-caption-capture", CaptionCapture);
