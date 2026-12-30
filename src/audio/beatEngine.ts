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

  private makeLogBinRanges(len: number, bands: number): [number, number][] {
    const ranges: [number, number][] = [];
    const minBin = 1;
    const maxBin = Math.max(minBin + bands, Math.floor(len * 0.85));
    for (let i = 0; i < bands; i++) {
      const t0 = i / bands;
      const t1 = (i + 1) / bands;
      const b0 = Math.min(len - 1, Math.floor(minBin * Math.pow(maxBin / minBin, t0)));
      const b1 = Math.min(len, Math.max(b0 + 1, Math.floor(minBin * Math.pow(maxBin / minBin, t1))));
      ranges.push([b0, b1]);
    }
    return ranges;
  }

  private cachedBinLen = 0;
  private cachedBinRanges: [number, number][] = [];

  public sample(
    nowSec: number,
    dtSec: number,
    bpm: number,
    isPlaying: boolean,
    songEnergy: number,
    reactiveStrength: number,
    songTimeSec?: number,
    vocalEnergy = 0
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
      if (len !== this.cachedBinLen) {
        this.cachedBinLen = len;
        this.cachedBinRanges = this.makeLogBinRanges(len, 24);
      }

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

      // Logarithmic 24-band musical EQ mapping with fast attack / smooth release
      const attack = Math.min(1, dtSec * 22);
      const release = Math.min(1, dtSec * 9);
      for (let b = 0; b < 24; b++) {
        const [start, end] = this.cachedBinRanges[b];
        let peak = 0;
        let sum = 0;
        for (let k = start; k < end; k++) {
          const val = this.freqData[k] / 255;
          sum += val;
          if (val > peak) peak = val;
        }
        const avg = sum / Math.max(1, end - start);
        // Subtle perceptual tilt so upper-mids/vocals read clearly beside bass
        const tilt = 0.85 + (b / 23) * 0.55;
        const target = Math.min(1, (avg * 0.55 + peak * 0.45) * tilt * reactiveStrength);
        const prev = this.spectrumBuf[b];
        this.spectrumBuf[b] = prev + (target - prev) * (target > prev ? attack : release);
      }

      const bassJump = rawBass - this.prevBass;
      if (rawBass > 0.3 && bassJump > 0.065 && nowSec - this.lastBeatTime > 0.22) {
        this.lastBeatTime = nowSec;
        this.beatPulse = Math.min(1, 0.72 + bassJump * 2.4);
        isBeatHit = true;
      }
      this.prevBass = rawBass;
    }

    // If audio element/mic is silent or unavailable (e.g. Live Bridge without mic),
    // phase-lock the EQ directly to the track's actual playback clock, BPM & vocal intensity.
    const fftTotal = rawBass + rawMid + rawTreble;
    if (!useFft || fftTotal < 0.04) {
      const safeBpm = Math.max(60, Math.min(180, bpm));
      const beatPeriod = 60 / safeBpm;
      const clock = typeof songTimeSec === 'number' && Number.isFinite(songTimeSec) ? songTimeSec : nowSec;
      const playingScale = isPlaying ? 1 : 0;

      const phase = ((clock % beatPeriod) + beatPeriod) % beatPeriod;
      const normPhase = phase / beatPeriod;
      const barPeriod = beatPeriod * 4;
      const barPhase = (((clock % barPeriod) + barPeriod) % barPeriod) / barPeriod;

      // Punchy kick on beats, snare accent on 2 & 4, shimmering hi-hat 8ths
      const kick = Math.exp(-normPhase * 7.2) * (0.58 + songEnergy * 0.42) * playingScale;
      const beatIndex = Math.floor(barPhase * 4);
      const isBackbeat = beatIndex === 1 || beatIndex === 3;
      const snare = isBackbeat ? Math.exp(-normPhase * 10.5) * 0.72 * playingScale : 0;
      const hatPhase = ((clock % (beatPeriod * 0.5)) + beatPeriod * 0.5) % (beatPeriod * 0.5);
      const hihat = Math.exp(-(hatPhase / (beatPeriod * 0.5)) * 8.5) * 0.42 * playingScale;
      const vox = Math.max(0, Math.min(1, vocalEnergy)) * playingScale;

      rawBass = kick * 0.9;
      rawMid = Math.max(snare * 0.68, vox * 0.82);
      rawTreble = hihat * 0.72 + vox * 0.25;

      const beatNum = Math.floor(clock / beatPeriod);
      if (isPlaying && beatNum !== Math.floor(this.lastBeatTime)) {
        this.lastBeatTime = beatNum;
        this.beatPulse = Math.min(1, 0.62 + songEnergy * 0.38);
        isBeatHit = true;
      } else if (!isPlaying) {
        this.lastBeatTime = beatNum;
      }

      const attack = Math.min(1, dtSec * 20);
      const release = Math.min(1, dtSec * 8.5);
      for (let b = 0; b < 24; b++) {
        // Symmetrical center-weighted musical contour: bass low/center, vocals mid, hats outer
        const f = b / 23;
        const distCenter = Math.abs(f - 0.5) * 2; // 0 at center, 1 at edges
        const lowBand = kick * Math.exp(-distCenter * distCenter * 4.2);
        const vocalBand =
          vox *
          Math.exp(-Math.pow((distCenter - 0.28) * 3.1, 2)) *
          (0.62 + 0.38 * Math.sin(clock * 11.5 + b * 0.95));
        const snareBand = snare * Math.exp(-Math.pow((distCenter - 0.45) * 3.4, 2));
        const hatBand = hihat * Math.pow(distCenter, 1.35) * (0.55 + 0.45 * Math.cos(clock * 16 + b * 1.4));
        const shimmer = isPlaying
          ? (Math.sin(clock * (4.2 + b * 0.31) + b * 0.75) * 0.5 + 0.5) * 0.14 * (0.5 + songEnergy * 0.5)
          : 0;

        const target = Math.max(
          0,
          Math.min(1, (lowBand * 0.85 + vocalBand * 0.78 + snareBand * 0.58 + hatBand * 0.52 + shimmer) * reactiveStrength)
        );
        const prev = this.spectrumBuf[b];
        this.spectrumBuf[b] = prev + (target - prev) * (target > prev ? attack : release);
      }
    }

    const decay = Math.exp(-dtSec * 6.8);
    this.beatPulse *= decay;

    const lerpRate = Math.min(1, dtSec * 12);
    this.smoothBass += (rawBass * reactiveStrength - this.smoothBass) * lerpRate;
    this.smoothMid += (rawMid * reactiveStrength - this.smoothMid) * lerpRate;
    this.smoothTreble += (rawTreble * reactiveStrength - this.smoothTreble) * lerpRate;

    const clampedBass = Math.min(1.25, Math.max(0, this.smoothBass));
    const clampedMid = Math.min(1.25, Math.max(0, this.smoothMid));
    const clampedTreble = Math.min(1.25, Math.max(0, this.smoothTreble));
    const overall = Math.min(1, clampedBass * 0.5 + clampedMid * 0.32 + clampedTreble * 0.18);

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
