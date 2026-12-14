import type { AcousticMaterialClass, FrictionEvent, ImpactEvent } from './physicsEngine';

interface AcousticProfile {
  /** Base frequency (Hz) for a 30 mm reference part. */
  baseHzAt30mm: number;
  /** Modal harmonic ratios (multiplied by fundamental). */
  modeRatios: number[];
  /** Relative amplitudes for each mode. */
  modeGains: number[];
  /** Decay time in seconds at 30 mm size. */
  decaySec: number;
  /** Transient click/noise mix [0..1]. */
  transientMix: number;
  /** Bandpass Q for friction rub noise. */
  rubQ: number;
  /** Base center frequency for rub noise. */
  rubHz: number;
}

const PROFILES: Record<AcousticMaterialClass, AcousticProfile> = {
  plastic: {
    baseHzAt30mm: 920,
    modeRatios: [1.0, 2.28, 3.85],
    modeGains: [0.55, 0.32, 0.16],
    decaySec: 0.065,
    transientMix: 0.65,
    rubQ: 4.5,
    rubHz: 1150,
  },
  metal: {
    baseHzAt30mm: 1650,
    modeRatios: [1.0, 2.76, 5.4, 8.9],
    modeGains: [0.55, 0.4, 0.25, 0.14],
    decaySec: 0.28,
    transientMix: 0.45,
    rubQ: 8.0,
    rubHz: 2400,
  },
  wood: {
    baseHzAt30mm: 540,
    modeRatios: [1.0, 1.86, 3.12],
    modeGains: [0.65, 0.28, 0.1],
    decaySec: 0.075,
    transientMix: 0.55,
    rubQ: 3.2,
    rubHz: 680,
  },
  glass: {
    baseHzAt30mm: 2400,
    modeRatios: [1.0, 2.42, 4.18],
    modeGains: [0.6, 0.35, 0.2],
    decaySec: 0.22,
    transientMix: 0.35,
    rubQ: 9.0,
    rubHz: 3100,
  },
  stone: {
    baseHzAt30mm: 460,
    modeRatios: [1.0, 2.15, 3.6],
    modeGains: [0.55, 0.25, 0.12],
    decaySec: 0.055,
    transientMix: 0.75,
    rubQ: 2.5,
    rubHz: 800,
  },
  fabric: {
    baseHzAt30mm: 220,
    modeRatios: [1.0],
    modeGains: [0.2],
    decaySec: 0.04,
    transientMix: 0.9,
    rubQ: 1.5,
    rubHz: 420,
  },
  rubber: {
    baseHzAt30mm: 270,
    modeRatios: [1.0, 1.72],
    modeGains: [0.48, 0.16],
    decaySec: 0.052,
    transientMix: 0.45,
    rubQ: 2.2,
    rubHz: 620,
  },
};

/**
 * Pure Web Audio API procedural physics sound engine.
 * Synthesizes impact/rattle clacks and tight-fit sliding/binding rubs
 * derived from each CAD body's real size, mass, and Appearance material.
 */
export class PhysicsAudioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;

  // Continuous filtered surface slide channel (no buzzy sawtooth oscillator)
  private rubSource: AudioBufferSourceNode | null = null;
  private rubFilter: BiquadFilterNode | null = null;
  private rubGain: GainNode | null = null;

  private muted = false;
  private lastImpactByPair = new Map<string, number>();

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.42;
    master.connect(ctx.destination);

    // 2-second white noise buffer shared by impact transients and friction rub
    const sampleCount = Math.floor(ctx.sampleRate * 2);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }

    // Continuous friction rub loop
    const rubSrc = ctx.createBufferSource();
    rubSrc.buffer = buffer;
    rubSrc.loop = true;

    const rubFilter = ctx.createBiquadFilter();
    rubFilter.type = 'bandpass';
    rubFilter.frequency.value = 1100;
    rubFilter.Q.value = 4.0;

    const rubGain = ctx.createGain();
    rubGain.gain.value = 0;

    rubSrc.connect(rubFilter);
    rubFilter.connect(rubGain);
    rubGain.connect(master);
    rubSrc.start();

    this.ctx = ctx;
    this.noiseBuffer = buffer;
    this.masterGain = master;
    this.rubSource = rubSrc;
    this.rubFilter = rubFilter;
    this.rubGain = rubGain;
    return ctx;
  }

  /** Call on user pointer/click gesture so browser autoplay policy unlocks AudioContext. */
  unlock(): void {
    if (this.muted) {
      this.silenceFriction();
      return;
    }
    this.ensureContext();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.02);
    }
  }

  processEvents(impacts: ImpactEvent[], frictions: FrictionEvent[]): void {
    if (this.muted) {
      this.silenceFriction();
      return;
    }
    if (impacts.length === 0 && frictions.length === 0) {
      this.silenceFriction();
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') return;

    const nowMs = performance.now();
    // Play at most 3 loudest impacts per frame to keep audio crisp
    const sorted = impacts.length > 3 ? [...impacts].sort((a, b) => b.intensity - a.intensity).slice(0, 3) : impacts;
    for (const imp of sorted) {
      const key = `${imp.bodyA}::${imp.bodyB ?? 'floor'}`;
      const last = this.lastImpactByPair.get(key) ?? 0;
      // 120ms cooldown prevents any rapid "d-d-d-d" chatter while sliding or bouncing
      if (nowMs - last < 120) continue;
      this.lastImpactByPair.set(key, nowMs);
      this.triggerImpact(ctx, imp);
    }

    this.updateFriction(ctx, frictions);
  }

  private triggerImpact(ctx: AudioContext, imp: ImpactEvent): void {
    if (!this.masterGain || !this.noiseBuffer) return;
    const profile = PROFILES[imp.material] ?? PROFILES.plastic;
    const t0 = ctx.currentTime;

    // Larger objects resonate lower; tiny parts click higher
    const clampedSize = Math.max(5, Math.min(350, imp.sizeMm));
    const sizePitchFactor = Math.pow(30 / clampedSize, 0.58);
    // Subtle random detune per strike so rattling sounds organic
    const jitter = 0.96 + Math.random() * 0.08;
    const fundamental = Math.max(120, Math.min(4800, profile.baseHzAt30mm * sizePitchFactor * jitter));
    const decay = profile.decaySec * Math.pow(clampedSize / 30, 0.32);
    const amp = Math.min(0.85, Math.pow(imp.intensity, 0.85) * 0.7);

    // Modal resonant sine bank
    for (let i = 0; i < profile.modeRatios.length; i += 1) {
      const freq = fundamental * profile.modeRatios[i]!;
      if (freq > ctx.sampleRate * 0.45) continue;
      const modeAmp = amp * profile.modeGains[i]!;
      const modeDecay = decay / (1 + i * 0.55);

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(modeAmp, t0 + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + modeDecay);

      osc.connect(env);
      env.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + modeDecay + 0.01);
    }

    // Crisp contact transient burst
    if (profile.transientMix > 0.05) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(Math.min(6000, fundamental * 2.1), t0);
      filter.Q.setValueAtTime(2.2, t0);

      const nEnv = ctx.createGain();
      const nDur = Math.min(0.035, decay * 0.45);
      nEnv.gain.setValueAtTime(0.0001, t0);
      nEnv.gain.linearRampToValueAtTime(amp * profile.transientMix * 0.6, t0 + 0.001);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + nDur);

      noise.connect(filter);
      filter.connect(nEnv);
      nEnv.connect(this.masterGain);
      noise.start(t0, Math.random() * 1.5, nDur + 0.01);
    }
  }

  private updateFriction(ctx: AudioContext, frictions: FrictionEvent[]): void {
    if (!this.rubGain || !this.rubFilter) return;
    if (frictions.length === 0) {
      this.silenceFriction();
      return;
    }

    // Pick dominant friction contact
    let top = frictions[0]!;
    for (let i = 1; i < frictions.length; i += 1) {
      const f = frictions[i]!;
      if (f.intensity + (f.tight ? 0.35 : 0) > top.intensity + (top.tight ? 0.35 : 0)) {
        top = f;
      }
    }

    const profile = PROFILES[top.material] ?? PROFILES.plastic;
    const sizeFactor = Math.pow(30 / Math.max(8, Math.min(250, top.sizeMm)), 0.45);
    const speedFactor = 0.75 + Math.min(1.5, top.slideSpeedMmS / 90);
    const now = ctx.currentTime;

    // Smooth, airy "shhh" bandpass noise — low Q so it sounds like smooth sliding, not whistling
    const targetFreq = Math.max(400, Math.min(4200, profile.rubHz * sizeFactor * speedFactor));
    this.rubFilter.frequency.setTargetAtTime(targetFreq, now, 0.04);
    this.rubFilter.Q.setTargetAtTime(1.4, now, 0.04);

    const targetRubGain = Math.min(0.16, top.intensity * 0.16);
    this.rubGain.gain.setTargetAtTime(targetRubGain, now, 0.035);
  }

  /** Immediately silence continuous rub/creak audio (e.g. on pause or reset). */
  silence(): void {
    this.silenceFriction();
  }

  private silenceFriction(): void {
    if (!this.ctx || !this.rubGain) return;
    const now = this.ctx.currentTime;
    this.rubGain.gain.setTargetAtTime(0, now, 0.03);
  }

  dispose(): void {
    this.silenceFriction();
    try {
      this.rubSource?.stop();
    } catch {
      // Ignore already stopped
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.noiseBuffer = null;
    this.masterGain = null;
    this.rubSource = null;
    this.rubFilter = null;
    this.rubGain = null;
    this.lastImpactByPair.clear();
  }
}
