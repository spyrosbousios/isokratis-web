import { createPitchDetector } from './pitch.js';

class VoicePitchProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.stride = Math.max(1, Math.round(sampleRate / 12000));
    const rate = sampleRate / this.stride;
    this.ring = new Float32Array(Math.ceil(.075 * rate));
    this.frame = new Float32Array(this.ring.length);
    this.detect = createPitchDetector(rate, this.frame.length, options.processorOptions.adaptive);
    this.hop = Math.ceil(.035 * rate);
    this.position = 0;
    this.remaining = this.ring.length;
    this.sum = 0;
    this.count = 0;
    this.connected = false;
  }

  process(inputs) {
    const channel = inputs[0][0];
    if (!channel?.length) {
      if (this.connected) {
        this.connected = false;
        this.position = this.sum = this.count = 0;
        this.remaining = this.ring.length;
        this.port.postMessage({ reason: 'no-input' });
      }
      return true;
    }
    this.connected = true;
    for (const sample of channel) {
      this.sum += sample;
      if (++this.count < this.stride) continue;
      this.ring[this.position] = this.sum / this.stride;
      this.position = (this.position + 1) % this.ring.length;
      this.sum = 0;
      this.count = 0;
      if (--this.remaining > 0) continue;
      this.remaining = this.hop;
      this.frame.set(this.ring.subarray(this.position));
      this.frame.set(this.ring.subarray(0, this.position), this.ring.length - this.position);
      this.port.postMessage(this.detect(this.frame));
    }
    // Output buffers stay silent. Only microphone input feeds the detector.
    return true;
  }
}

registerProcessor('isokratis-voice-pitch', VoicePitchProcessor);
