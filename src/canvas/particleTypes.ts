export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  kind: 'ember' | 'flame' | 'smoke' | 'droplet' | 'bubble' | 'spark' | 'dust' | 'starburst';
  hue: number;
  alpha: number;
  seed: number;
}

export interface Ripple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: string;
  lineWidth: number;
}

export interface StarNode {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  depth: number; // 0.2..1.0
  size: number;
  twinklePhase: number;
  twinkleSpeed: number;
  vx: number;
  vy: number;
}

export interface Meteor {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  length: number;
}

export interface SyllableAnchor {
  x: number;
  y: number;
  wordIndex: number;
  syllableIndex: number;
  litAt: number;
  energy: number;
}

export interface PlacedWord {
  wordIndex: number;
  text: string;
  x: number;
  y: number; // baseline
  width: number;
  height: number;
  startMs: number;
  endMs: number;
  syllables: {
    text: string;
    x: number;
    width: number;
    startMs: number;
    endMs: number;
  }[];
}
