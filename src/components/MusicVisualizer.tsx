import { useEffect, useRef } from 'react';
import { isLowMemoryDevice } from '../lib/api';
import type { CoverPalette, RgbTriple } from '../lib/coverColor';
import type { FrequencyReadResult } from './AudioEngine';

export type ActiveVisualizerStyle = 'silk' | 'orb' | 'strings';
export type VisualizerPreset = 'off' | 'auto' | ActiveVisualizerStyle;
export type ManualVisualizerTheme = 'midnight' | 'aurora' | 'ember' | 'lunar';
export type VisualizerTheme = 'auto' | ManualVisualizerTheme;

export interface ThemePalette {
  id: ManualVisualizerTheme;
  label: string;
  swatch: string;
  primary: RgbTriple;
  secondary: RgbTriple;
  highlight: RgbTriple;
  glow: RgbTriple;
}

export const VISUALIZER_THEMES: Record<ManualVisualizerTheme, ThemePalette> = {
  midnight: {
    id: 'midnight',
    label: 'Midnight',
    swatch: '#818cf8',
    primary: [99, 102, 241],
    secondary: [192, 132, 252],
    highlight: [253, 164, 175],
    glow: [49, 46, 129],
  },
  aurora: {
    id: 'aurora',
    label: 'Aurora',
    swatch: '#2dd4bf',
    primary: [45, 212, 191],
    secondary: [56, 189, 248],
    highlight: [165, 180, 252],
    glow: [17, 94, 89],
  },
  ember: {
    id: 'ember',
    label: 'Ember',
    swatch: '#fb923c',
    primary: [251, 146, 60],
    secondary: [251, 191, 36],
    highlight: [253, 186, 116],
    glow: [124, 45, 18],
  },
  lunar: {
    id: 'lunar',
    label: 'Lunar',
    swatch: '#e7e5e4',
    primary: [214, 211, 209],
    secondary: [168, 162, 158],
    highlight: [245, 245, 244],
    glow: [68, 64, 60],
  },
};

interface MusicVisualizerProps {
  enabled: boolean;
  preset: ActiveVisualizerStyle;
  theme: VisualizerTheme;
  customPalette?: CoverPalette | null;
  isPlaying: boolean;
  volume: number;
  trackSeed?: string;
  getFrequencyData: (target: Uint8Array<ArrayBuffer>) => FrequencyReadResult;
}

const FFT_BINS = 256;
const BAND_COUNT = 48;
const TARGET_FRAME_MS = 32; // ~30 FPS cap to protect CPU/battery on ultra-low-end hardware

const LOG_BAND_RANGES: Array<[number, number]> = (() => {
  const ranges: Array<[number, number]> = [];
  const minBin = 1;
  const maxBin = 175;
  for (let i = 0; i < BAND_COUNT; i++) {
    const t0 = i / BAND_COUNT;
    const t1 = (i + 1) / BAND_COUNT;
    const b0 = Math.floor(minBin * Math.pow(maxBin / minBin, t0));
    const b1 = Math.max(b0 + 1, Math.floor(minBin * Math.pow(maxBin / minBin, t1)));
    ranges.push([Math.min(FFT_BINS - 1, b0), Math.min(FFT_BINS, b1)]);
  }
  return ranges;
})();

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 10000;
}

function rgbStr(c: RgbTriple): string {
  return `${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}`;
}

function lerpTriple(cur: RgbTriple, target: RgbTriple, alpha: number): number {
  let maxDiff = 0;
  for (let i = 0; i < 3; i++) {
    const diff = target[i] - cur[i];
    if (Math.abs(diff) > maxDiff) maxDiff = Math.abs(diff);
    cur[i] += diff * alpha;
  }
  return maxDiff;
}

export function MusicVisualizer({
  enabled,
  preset,
  theme,
  customPalette = null,
  isPlaying,
  volume,
  trackSeed = 'litem',
  getFrequencyData,
}: MusicVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wakeLoopRef = useRef<(() => void) | null>(null);

  const targetPalette: CoverPalette =
    theme === 'auto'
      ? customPalette || VISUALIZER_THEMES.midnight
      : VISUALIZER_THEMES[theme];

  const seedNum = hashSeed(trackSeed);
  const songDynamics = {
    seedPhase: seedNum * 0.017,
    tempoScale: 0.78 + ((seedNum % 55) / 100),
    waveSpread: 0.22 + (((seedNum >> 4) % 32) / 100),
    bassDrive: 0.65 + (((seedNum >> 7) % 35) / 100),
    harmonicRatio: 1.9 + (((seedNum >> 10) % 18) / 10),
  };

  const stateRef = useRef({
    isPlaying,
    volume,
    preset,
    targetPalette,
    ...songDynamics,
    getFrequencyData,
  });

  stateRef.current = {
    isPlaying,
    volume,
    preset,
    targetPalette,
    ...songDynamics,
    getFrequencyData,
  };

  useEffect(() => {
    if (enabled && isPlaying) {
      wakeLoopRef.current?.();
    }
  }, [enabled, isPlaying]);

  useEffect(() => {
    if (!enabled) {
      wakeLoopRef.current = null;
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const rawBins = new Uint8Array(FFT_BINS);
    const smoothBands = new Float32Array(BAND_COUNT);
    const peakDots = new Float32Array(BAND_COUNT);

    const silkPtsX = new Float32Array(34);
    const silkPtsY = new Float32Array(34);
    const orbVx = new Float32Array(56);
    const orbVy = new Float32Array(56);

    const initialPal = stateRef.current.targetPalette;
    const curPrimary: RgbTriple = [...initialPal.primary];
    const curSecondary: RgbTriple = [...initialPal.secondary];
    const curHighlight: RgbTriple = [...initialPal.highlight];
    const curGlow: RgbTriple = [...initialPal.glow];

    let width = 0;
    let height = 0;
    let rafId = 0;
    let lastDrawTs = 0;
    let lastGradTs = 0;
    let masterEnvelope = stateRef.current.isPlaying ? 0.01 : 0;
    let prevBass = 0;
    let rippleRadius = 0;
    let rippleAlpha = 0;

    let silkStrokeGrad: CanvasGradient | null = null;
    let silkFillGrad1: CanvasGradient | null = null;
    let silkFillGrad2: CanvasGradient | null = null;
    let stringsGrad: CanvasGradient | null = null;

    const rebuildGradients = () => {
      if (width <= 0 || height <= 0) return;
      const p = rgbStr(curPrimary);
      const s = rgbStr(curSecondary);
      const h = rgbStr(curHighlight);
      const g = rgbStr(curGlow);

      silkStrokeGrad = ctx.createLinearGradient(0, 0, width, 0);
      silkStrokeGrad.addColorStop(0, `rgba(${p}, 0.05)`);
      silkStrokeGrad.addColorStop(0.28, `rgba(${p}, 0.58)`);
      silkStrokeGrad.addColorStop(0.5, `rgba(${h}, 0.78)`);
      silkStrokeGrad.addColorStop(0.72, `rgba(${s}, 0.58)`);
      silkStrokeGrad.addColorStop(1, `rgba(${s}, 0.05)`);

      const silkTop = height * 0.45;
      silkFillGrad1 = ctx.createLinearGradient(0, silkTop, 0, height);
      silkFillGrad1.addColorStop(0, `rgba(${p}, 0.25)`);
      silkFillGrad1.addColorStop(0.55, `rgba(${g}, 0.11)`);
      silkFillGrad1.addColorStop(1, 'rgba(0, 0, 0, 0)');

      silkFillGrad2 = ctx.createLinearGradient(0, silkTop, 0, height);
      silkFillGrad2.addColorStop(0, `rgba(${s}, 0.18)`);
      silkFillGrad2.addColorStop(0.6, `rgba(${p}, 0.06)`);
      silkFillGrad2.addColorStop(1, 'rgba(0, 0, 0, 0)');

      stringsGrad = ctx.createLinearGradient(0, height * 0.2, 0, height * 0.8);
      stringsGrad.addColorStop(0, `rgba(${s}, 0.06)`);
      stringsGrad.addColorStop(0.35, `rgba(${p}, 0.58)`);
      stringsGrad.addColorStop(0.5, `rgba(${h}, 0.88)`);
      stringsGrad.addColorStop(0.65, `rgba(${p}, 0.58)`);
      stringsGrad.addColorStop(1, `rgba(${s}, 0.06)`);
    };

    const resize = () => {
      const dpr = isLowMemoryDevice() ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rebuildGradients();
    };

    resize();
    window.addEventListener('resize', resize);

    const drawSilkMode = (
      pStr: string,
      gStr: string,
      t: number,
      bass: number,
      mid: number,
      env: number
    ) => {
      const baseLineY = height * 0.72;
      const maxAmp = Math.min(height * 0.26, 175) * (0.28 + 0.72 * env);

      const glowRadius = Math.min(width, height) * (0.38 + (bass * 0.12 + 0.04) * env);
      const rad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.46,
        10,
        width * 0.5,
        height * 0.46,
        glowRadius
      );
      rad.addColorStop(0, `rgba(${pStr}, ${((0.07 + bass * 0.12) * env).toFixed(3)})`);
      rad.addColorStop(0.5, `rgba(${gStr}, ${((0.04 + mid * 0.07) * env).toFixed(3)})`);
      rad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, width, height);

      const layers = [
        { phase: 0, speed: 0.9, yOffset: -12, scale: 1.0, bandShift: 0, fill: silkFillGrad1, strokeAlpha: 0.75, lineWidth: 1.65 },
        { phase: 1.9, speed: -0.65, yOffset: 8, scale: 0.78, bandShift: 8, fill: silkFillGrad2, strokeAlpha: 0.46, lineWidth: 1.25 },
        { phase: 3.7, speed: 0.45, yOffset: 24, scale: 0.56, bandShift: 16, fill: null, strokeAlpha: 0.28, lineWidth: 1.0 },
      ];

      const pointsCount = silkPtsX.length;
      const stepX = width / (pointsCount - 1);

      for (let l = 0; l < layers.length; l++) {
        const layer = layers[l];

        for (let i = 0; i < pointsCount; i++) {
          const normX = i / (pointsCount - 1);
          const edgeTaper = Math.sin(normX * Math.PI);
          const centerDist = Math.abs(normX - 0.5) * 2;
          const bIdx = Math.min(
            BAND_COUNT - 1,
            Math.floor(centerDist * 30 + layer.bandShift)
          );
          const bandEnergy = smoothBands[bIdx];
          const harmonicMotion =
            Math.sin(normX * 7.2 + t * layer.speed + layer.phase) * 0.4 +
            Math.cos(normX * 12.5 - t * layer.speed * 1.3) * 0.2;

          const lift =
            edgeTaper *
            maxAmp *
            layer.scale *
            (bandEnergy * 0.85 + Math.max(0, harmonicMotion) * (0.08 + bandEnergy * 0.28));

          silkPtsX[i] = i * stepX;
          silkPtsY[i] = baseLineY + layer.yOffset - lift;
        }

        if (layer.fill) {
          ctx.globalAlpha = env;
          ctx.beginPath();
          ctx.moveTo(0, height);
          ctx.lineTo(silkPtsX[0], silkPtsY[0]);
          for (let i = 0; i < pointsCount - 1; i++) {
            const mx = (silkPtsX[i] + silkPtsX[i + 1]) * 0.5;
            const my = (silkPtsY[i] + silkPtsY[i + 1]) * 0.5;
            ctx.quadraticCurveTo(silkPtsX[i], silkPtsY[i], mx, my);
          }
          ctx.lineTo(silkPtsX[pointsCount - 1], silkPtsY[pointsCount - 1]);
          ctx.lineTo(width, height);
          ctx.closePath();
          ctx.fillStyle = layer.fill;
          ctx.fill();
        }

        ctx.globalAlpha = layer.strokeAlpha * env;
        ctx.beginPath();
        ctx.moveTo(silkPtsX[0], silkPtsY[0]);
        for (let i = 0; i < pointsCount - 1; i++) {
          const mx = (silkPtsX[i] + silkPtsX[i + 1]) * 0.5;
          const my = (silkPtsY[i] + silkPtsY[i + 1]) * 0.5;
          ctx.quadraticCurveTo(silkPtsX[i], silkPtsY[i], mx, my);
        }
        ctx.lineTo(silkPtsX[pointsCount - 1], silkPtsY[pointsCount - 1]);
        ctx.strokeStyle = silkStrokeGrad || `rgba(${pStr}, 0.6)`;
        ctx.lineWidth = layer.lineWidth;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };

    const drawOrbMode = (
      pStr: string,
      sStr: string,
      hStr: string,
      t: number,
      bass: number,
      mid: number,
      treble: number,
      env: number
    ) => {
      const cx = width * 0.5;
      const cy = height * 0.5;
      const minDim = Math.min(width, height);
      const baseR = Math.max(104, Math.min(220, minDim * 0.27)) * (0.9 + 0.1 * env);

      const ambientR = baseR * (1.85 + bass * 0.35);
      const rad = ctx.createRadialGradient(cx, cy, baseR * 0.2, cx, cy, ambientR);
      rad.addColorStop(0, `rgba(${pStr}, ${((0.08 + bass * 0.14) * env).toFixed(3)})`);
      rad.addColorStop(0.55, `rgba(${sStr}, ${((0.03 + mid * 0.07) * env).toFixed(3)})`);
      rad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = rad;
      ctx.fillRect(cx - ambientR, cy - ambientR, ambientR * 2, ambientR * 2);

      if (rippleAlpha > 0.01) {
        ctx.beginPath();
        ctx.arc(cx, cy, baseR + rippleRadius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${hStr}, ${(rippleAlpha * env).toFixed(3)})`;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      const contours = [
        { scaleR: 1.0, amp: minDim * 0.09, rot: t * 0.22, color: pStr, alpha: 0.72, fillAlpha: 0.08, width: 1.7, offset: 0 },
        { scaleR: 1.09, amp: minDim * 0.065, rot: -t * 0.16, color: sStr, alpha: 0.44, fillAlpha: 0.03, width: 1.2, offset: 10 },
      ];

      const segments = orbVx.length;
      for (let c = 0; c < contours.length; c++) {
        const cfg = contours[c];

        for (let i = 0; i < segments; i++) {
          const angle = (i / segments) * Math.PI * 2 + cfg.rot;
          const mirrorFrac = Math.abs((i / segments) * 2 - 1);
          const bIdx = Math.min(BAND_COUNT - 1, Math.floor(mirrorFrac * 34 + cfg.offset));
          const band = smoothBands[bIdx];
          const organicRipple =
            Math.sin(angle * 3 + t * 1.4) * (0.04 + bass * 0.06) +
            Math.cos(angle * 5 - t * 2.1) * (0.02 + treble * 0.05);

          const r = baseR * cfg.scaleR + cfg.amp * env * (band * 0.92 + organicRipple);
          orbVx[i] = cx + Math.cos(angle) * r;
          orbVy[i] = cy + Math.sin(angle) * r;
        }

        ctx.beginPath();
        const startMidX = (orbVx[segments - 1] + orbVx[0]) * 0.5;
        const startMidY = (orbVy[segments - 1] + orbVy[0]) * 0.5;
        ctx.moveTo(startMidX, startMidY);
        for (let i = 0; i < segments; i++) {
          const next = (i + 1) % segments;
          const mx = (orbVx[i] + orbVx[next]) * 0.5;
          const my = (orbVy[i] + orbVy[next]) * 0.5;
          ctx.quadraticCurveTo(orbVx[i], orbVy[i], mx, my);
        }
        ctx.closePath();

        ctx.fillStyle = `rgba(${cfg.color}, ${((cfg.fillAlpha + bass * 0.06) * env).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(${cfg.color}, ${((cfg.alpha + mid * 0.2) * env).toFixed(3)})`;
        ctx.lineWidth = cfg.width;
        ctx.stroke();
      }
    };

    const drawStringsMode = (pStr: string, hStr: string, bass: number, env: number) => {
      const cy = height * 0.5;
      const stringCount = 44;
      const totalSpan = Math.min(width * 0.84, 820);
      const step = totalSpan / (stringCount - 1);
      const startX = (width - totalSpan) * 0.5;
      const maxHalfH = Math.min(height * 0.3, 210) * (0.25 + 0.75 * env);

      ctx.fillStyle = `rgba(${pStr}, ${((0.08 + bass * 0.14) * env).toFixed(3)})`;
      ctx.fillRect(startX, cy, totalSpan, 1);

      ctx.lineCap = 'round';
      for (let i = 0; i < stringCount; i++) {
        const norm = i / (stringCount - 1);
        const centerDist = Math.abs(norm - 0.5) * 2;
        const bIdx = Math.min(BAND_COUNT - 1, Math.floor(centerDist * 38));
        const val = smoothBands[bIdx];
        const bell = Math.cos(centerDist * Math.PI * 0.42);
        const halfH = Math.max(2, val * maxHalfH * bell);
        const x = startX + i * step;

        ctx.beginPath();
        ctx.moveTo(x, cy - halfH);
        ctx.lineTo(x, cy + halfH);
        ctx.strokeStyle = stringsGrad || `rgba(${pStr}, 0.65)`;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = (0.22 + val * 0.75) * env;
        ctx.stroke();

        if (peakDots[bIdx] > 0.06) {
          const dotOffset = peakDots[bIdx] * maxHalfH * bell + 7;
          ctx.fillStyle = `rgba(${hStr}, ${((0.35 + peakDots[bIdx] * 0.5) * env).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, cy - dotOffset, 1.35, 0, Math.PI * 2);
          ctx.arc(x, cy + dotOffset, 1.35, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };

    const renderFrame = (ts: number) => {
      if (document.hidden) {
        rafId = 0;
        return;
      }

      if (lastDrawTs !== 0 && ts - lastDrawTs < TARGET_FRAME_MS) {
        rafId = window.requestAnimationFrame(renderFrame);
        return;
      }

      const dt = lastDrawTs === 0 ? 0.032 : Math.min(0.06, Math.max(0.008, (ts - lastDrawTs) * 0.001));
      lastDrawTs = ts;

      const {
        isPlaying: playing,
        volume: vol,
        preset: currentPreset,
        targetPalette: nextPal,
        seedPhase,
        tempoScale,
        waveSpread,
        bassDrive,
        harmonicRatio,
        getFrequencyData: readFreq,
      } = stateRef.current;

      // Smoothly crossfade cover-art or preset colors over ~1s
      const colorAlpha = 1 - Math.exp(-3.2 * dt);
      const maxColorDelta = Math.max(
        lerpTriple(curPrimary, nextPal.primary, colorAlpha),
        lerpTriple(curSecondary, nextPal.secondary, colorAlpha),
        lerpTriple(curHighlight, nextPal.highlight, colorAlpha),
        lerpTriple(curGlow, nextPal.glow, colorAlpha)
      );
      if (maxColorDelta > 0.8 && ts - lastGradTs >= 85) {
        lastGradTs = ts;
        rebuildGradients();
      } else if (maxColorDelta <= 0.8 && maxColorDelta > 0.05) {
        rebuildGradients();
      }

      const pStr = rgbStr(curPrimary);
      const sStr = rgbStr(curSecondary);
      const hStr = rgbStr(curHighlight);
      const gStr = rgbStr(curGlow);

      // Frame-rate-independent smooth fade in/out on Play/Pause
      const targetEnv = playing ? 1 : 0;
      const envRate = playing ? 6.5 : 4.2;
      const envAlpha = 1 - Math.exp(-envRate * dt);
      masterEnvelope += (targetEnv - masterEnvelope) * envAlpha;
      if (!playing && masterEnvelope < 0.003) {
        masterEnvelope = 0;
      }

      const sourceMode = readFreq(rawBins);
      const volScale = Math.max(0.12, Math.min(1, vol / 100));

      let liveEnergy = 0;
      if (sourceMode === 'live') {
        for (let i = 0; i < FFT_BINS; i++) {
          liveEnergy += rawBins[i];
        }
      }

      const usePlaybackEnvelope = playing && vol > 0 && sourceMode === 'embed';
      const t = ts * 0.001 + seedPhase;
      const riseFactor = 1 - Math.exp(-15 * dt);
      const fallFactor = 1 - Math.exp(-(playing ? 5.2 : 3.2) * dt);

      for (let b = 0; b < BAND_COUNT; b++) {
        let targetVal = 0;
        if (!playing || vol <= 0) {
          targetVal = 0;
        } else if (sourceMode === 'live' && liveEnergy > 0) {
          const [startBin, endBin] = LOG_BAND_RANGES[b];
          let sum = 0;
          let count = 0;
          for (let k = startBin; k < endBin; k++) {
            sum += rawBins[k];
            count++;
          }
          const avg = count > 0 ? sum / (count * 255) : 0;
          targetVal = Math.min(1, Math.pow(avg, 0.86) * (1 + (b / BAND_COUNT) * 0.25));
        } else if (usePlaybackEnvelope) {
          const r = b / BAND_COUNT;
          const kick =
            Math.pow(0.5 + 0.5 * Math.sin(t * 2.45 * tempoScale), 2.8) *
            Math.exp(-r * 3.6) *
            bassDrive;
          const groove =
            (0.5 + 0.5 * Math.sin(t * 1.35 * tempoScale + b * waveSpread)) *
            (1 - r * 0.52) *
            0.44;
          const air =
            (0.5 + 0.5 * Math.cos(t * 2.1 * harmonicRatio - b * (waveSpread * 1.65))) * 0.2;
          targetVal = Math.min(1, (kick * 0.8 + groove + air) * volScale);
        }

        const lerp = targetVal > smoothBands[b] ? riseFactor : fallFactor;
        smoothBands[b] += (targetVal - smoothBands[b]) * lerp;

        if (smoothBands[b] > peakDots[b]) {
          peakDots[b] = smoothBands[b];
        } else {
          peakDots[b] = Math.max(0, peakDots[b] - dt * 0.35);
        }
      }

      const bass =
        (smoothBands[0] + smoothBands[1] + smoothBands[2] + smoothBands[3] + smoothBands[4]) / 5;
      let midSum = 0;
      for (let i = 8; i < 24; i++) midSum += smoothBands[i];
      const mid = midSum / 16;
      let trebleSum = 0;
      for (let i = 28; i < BAND_COUNT; i++) trebleSum += smoothBands[i];
      const treble = trebleSum / (BAND_COUNT - 28);

      if (playing && bass - prevBass > 0.09 && bass > 0.35 && rippleAlpha < 0.2) {
        rippleRadius = 4;
        rippleAlpha = 0.42;
      }
      prevBass = bass;
      if (rippleAlpha > 0) {
        rippleRadius += dt * 78;
        rippleAlpha *= Math.exp(-3.1 * dt);
        if (rippleAlpha < 0.004) rippleAlpha = 0;
      }

      ctx.clearRect(0, 0, width, height);

      if (masterEnvelope > 0) {
        if (currentPreset === 'silk') {
          drawSilkMode(pStr, gStr, t, bass, mid, masterEnvelope);
        } else if (currentPreset === 'orb') {
          drawOrbMode(pStr, sStr, hStr, t, bass, mid, treble, masterEnvelope);
        } else {
          drawStringsMode(pStr, hStr, bass, masterEnvelope);
        }
      }

      if (!playing && masterEnvelope === 0 && rippleAlpha === 0) {
        rafId = 0;
        lastDrawTs = 0;
        return;
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    const startLoop = () => {
      if (document.hidden || rafId !== 0) return;
      lastDrawTs = 0;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    wakeLoopRef.current = startLoop;

    const handleVisibilityChange = () => {
      if (document.hidden && rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
        lastDrawTs = 0;
      } else if (!document.hidden && (stateRef.current.isPlaying || masterEnvelope > 0)) {
        startLoop();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (stateRef.current.isPlaying) {
      startLoop();
    }

    return () => {
      wakeLoopRef.current = null;
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, width, height);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-0"
    />
  );
}
