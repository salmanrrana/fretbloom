// Batch 50 ms at a time so the UI doesn't need to handle every render quantum.
class TabRecorder extends AudioWorkletProcessor {
  private left = new Float32Array(sampleRate / 20)
  private right = new Float32Array(this.left.length)
  private used = 0
  private done = false
  private paused = false

  constructor() {
    super()
    this.port.onmessage = ({ data }) => {
      if (data === 'pause' || data === 'resume') {
        if (this.used) this.flush()
        this.paused = data === 'pause'
        return
      }
      this.done = true
      if (this.used) this.flush()
      this.port.postMessage(null)
    }
  }

  private flush() {
    const mono = new Float32Array(this.used)
    let stereoEnergy = 0
    let monoEnergy = 0
    for (let i = 0; i < this.used; i++) {
      const l = this.left[i]
      const r = this.right[i]
      mono[i] = (l + r) / 2
      stereoEnergy += (l * l + r * r) / 2
      monoEnergy += mono[i] * mono[i]
    }
    // Stick to the same side when opposite-phase channels nearly cancel.
    if (monoEnergy < stereoEnergy * 0.02)
      mono.set(this.left.subarray(0, this.used))
    this.port.postMessage(mono, [mono.buffer])
    this.used = 0
  }

  process(inputs: Float32Array[][]) {
    if (this.done) return false
    if (this.paused) return true
    const [left, right = left] = inputs[0]
    if (!left) return true
    for (let i = 0; i < left.length; i++) {
      this.left[this.used] = left[i]
      this.right[this.used] = right[i]
      if (++this.used === this.left.length) this.flush()
    }
    // Leave the output silent. The shared tab already plays the music.
    return true
  }
}

registerProcessor('fretbloom-tab-recorder', TabRecorder)
