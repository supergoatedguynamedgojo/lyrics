export interface AudioMetrics {
  bass: number; // 0..1
  mid: number; // 0..1
  treble: number; // 0..1
  energy: number; // 0..1 overall
  beat: number; // 0..1 sharp transient impulse that decays smoothly
  isBeatHit: boolean;
  spectrum: number[]; // 24 normalized bars
}

/**
 * Unified beat engine supporting:
 * 1) Procedural BPM-synced pulse envelope (works immediately with zero permissions)
 * 2) Real Web Audio FFT analysis from HTMLAudioElement (preview / uploaded audio)
 * 3) Live microphone / line-in FFT analysis
 */
export class BeatEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private mediaSourceNode: MediaElementAudioSourceNode | null = null;
  private micStream: MediaStream | null = null;
  private micSourceNode: MediaStreamAudioSourceNode | null = null;
  private connectedElement: HTMLAudioElement | null = null;

  private lastBeatTime = 0;
  private beatPulse = 0;
  private prevBass = 0;
  private smoothBass = 0;
  private smoothMid = 0;
  private smoothTreble = 0;
  private mode: 'pulse' | 'element' | 'mic' = 'pulse';
  private spectrumBuf: number[] = new Array(24).fill(0);

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    if (!this.analyser && this.ctx) {
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.72;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount) as Uint8Array<ArrayBuffer>;
    }
    return this.ctx;
  }

  public usePulseMode(): void {
    this.stopMic();
    this.mode = 'pulse';
  }

  public connectAudioElement(audio: HTMLAudioElement): boolean {
    const ctx = this.ensureContext();
    if (!ctx || !this.analyser) return false;
    this.stopMic();
    try {
      if (this.connectedElement !== audio) {
        if (this.mediaSourceNode) {
          this.mediaSourceNode.disconnect();
        }
        this.mediaSourceNode = ctx.createMediaElementSource(audio);
        this.mediaSourceNode.connect(this.analyser);
        this.analyser.connect(ctx.destination);
        this.connectedElement = audio;
      }
      this.mode = 'element';
      return true;
    } catch {
      this.mode = 'pulse';
      return false;
    }
  }

  public async connectMicrophone(): Promise<{ ok: boolean; error?: string }> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return { ok: false, error: 'Microphone access is not available in this browser.' };
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const ctx = this.ensureContext();
      if (!ctx || !this.analyser) {
        stream.getTracks().forEach((t) => t.stop());
        return { ok: false, error: 'Web Audio API unavailable.' };
      }
      this.stopMic();
      this.micStream = stream;
      this.micSourceNode = ctx.createMediaStreamSource(stream);
      this.micSourceNode.connect(this.analyser);
      // Do NOT connect mic directly to destination to avoid feedback
      this.mode = 'mic';
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone permission was denied.';
      return { ok: false, error: msg };
    }
  }

  public stopMic(): void {
    if (this.micSourceNode) {
      try {
        this.micSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.micSourceNode = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.mode === 'mic') {
      this.mode = 'pulse';
    }
  }

  public sample(
    nowSec: number,
    dtSec: number,
    bpm: number,
    isPlaying: boolean,
    songEnergy: number,
    reactiveStrength: number
  ): AudioMetrics {
    let rawBass = 0;
    let rawMid = 0;
    let rawTreble = 0;
    let isBeatHit = false;

    const useFft =
      (this.mode === 'mic' || (this.mode === 'element' && isPlaying)) &&
      this.analyser &&
      this.freqData;

    if (useFft && this.analyser && this.freqData) {
      this.analyser.getByteFrequencyData(this.freqData);
      const len = this.freqData.length;
      const bassEnd = Math.max(4, Math.floor(len * 0.1));
      const midEnd = Math.max(12, Math.floor(len * 0.42));

      let bSum = 0;
      for (let i = 0; i < bassEnd; i++) bSum += this.freqData[i];
      rawBass = bSum / (bassEnd * 255);

      let mSum = 0;
      for (let i = bassEnd; i < midEnd; i++) mSum += this.freqData[i];
      rawMid = mSum / ((midEnd - bassEnd) * 255);

      let tSum = 0;
      for (let i = midEnd; i < len; i++) tSum += this.freqData[i];
      rawTreble = tSum / ((len - midEnd) * 255);

      // Update spectrum bars
      const step = Math.max(1, Math.floor(len / 24));
      for (let b = 0; b < 24; b++) {
        const v = this.freqData[Math.min(len - 1, b * step)] / 255;
        this.spectrumBuf[b] = this.spectrumBuf[b] * 0.65 + v * 0.35;
      }

      const bassJump = rawBass - this.prevBass;
      if (rawBass > 0.36 && bassJump > 0.08 && nowSec - this.lastBeatTime > 0.24) {
        this.lastBeatTime = nowSec;
        this.beatPulse = Math.min(1, 0.72 + bassJump * 2.2);
        isBeatHit = true;
      }
      this.prevBass = rawBass;
    }

    // Blend in subtle procedural BPM pulse if audio signal is silent or in pulse mode
    const fftTotal = rawBass + rawMid + rawTreble;
    if (!useFft || fftTotal < 0.05) {
      const safeBpm = Math.max(60, Math.min(175, bpm));
      const beatPeriod = 60 / safeBpm;
      const phase = ((nowSec % beatPeriod) + beatPeriod) % beatPeriod;
      const normPhase = phase / beatPeriod;
      const playingScale = isPlaying ? 1 : 0.32;

      const kick = Math.exp(-normPhase * 7.5) * (0.55 + songEnergy * 0.45) * playingScale;
      const snarePhase = (((nowSec + beatPeriod * 0.5) % (beatPeriod * 2)) + beatPeriod * 2) % (beatPeriod * 2);
      const snare = Math.exp(-(snarePhase / (beatPeriod * 2)) * 12) * 0.55 * playingScale;
      const hihat = Math.abs(Math.sin(nowSec * (Math.PI * 2 / (beatPeriod * 0.5)))) * 0.38 * playingScale;

      rawBass = kick * 0.88 + 0.08;
      rawMid = snare * 0.6 + (Math.sin(nowSec * 1.9) * 0.12 + 0.24) * playingScale;
      rawTreble = hihat * 0.7 + 0.1;

      if (isPlaying && nowSec - this.lastBeatTime >= beatPeriod * 0.94) {
        this.lastBeatTime = nowSec;
        this.beatPulse = Math.min(1, 0.65 + songEnergy * 0.35);
        isBeatHit = true;
      }

      for (let b = 0; b < 24; b++) {
        const f = b / 23;
        const wave =
          Math.sin(nowSec * (2.5 + b * 0.18) + b * 0.65) * 0.22 +
          kick * (1 - f * 0.75) * 0.7 +
          snare * (1 - Math.abs(f - 0.5) * 1.6) * 0.4;
        this.spectrumBuf[b] = Math.max(0.06, Math.min(1, wave * playingScale + 0.12));
      }
    }

    const decay = Math.exp(-dtSec * 6.8);
    this.beatPulse *= decay;

    const lerpRate = Math.min(1, dtSec * 10);
    this.smoothBass += (rawBass * reactiveStrength - this.smoothBass) * lerpRate;
    this.smoothMid += (rawMid * reactiveStrength - this.smoothMid) * lerpRate;
    this.smoothTreble += (rawTreble * reactiveStrength - this.smoothTreble) * lerpRate;

    const clampedBass = Math.min(1.25, Math.max(0, this.smoothBass));
    const clampedMid = Math.min(1.25, Math.max(0, this.smoothMid));
    const clampedTreble = Math.min(1.25, Math.max(0, this.smoothTreble));
    const overall = Math.min(1, (clampedBass * 0.5 + clampedMid * 0.32 + clampedTreble * 0.18));

    return {
      bass: clampedBass,
      mid: clampedMid,
      treble: clampedTreble,
      energy: overall,
      beat: Math.min(1, this.beatPulse * reactiveStrength),
      isBeatHit,
      spectrum: this.spectrumBuf,
    };
  }

  public dispose(): void {
    this.stopMic();
    if (this.mediaSourceNode) {
      try {
        this.mediaSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.mediaSourceNode = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
