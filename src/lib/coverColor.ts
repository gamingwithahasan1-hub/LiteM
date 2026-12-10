import { apiUrl } from './api';

export type RgbTriple = [number, number, number];

export interface CoverPalette {
  primary: RgbTriple;
  secondary: RgbTriple;
  highlight: RgbTriple;
  glow: RgbTriple;
  swatch: string;
}

const DEFAULT_FALLBACK_PALETTE: CoverPalette = {
  primary: [99, 102, 241],
  secondary: [192, 132, 252],
  highlight: [253, 164, 175],
  glow: [49, 46, 129],
  swatch: 'rgb(99, 102, 241)',
};

const MAX_PALETTE_CACHE = 64;
const paletteCache = new Map<string, CoverPalette>();
const inFlightCache = new Map<string, Promise<CoverPalette>>();

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(hDeg: number, s: number, l: number): RgbTriple {
  const h = ((hDeg % 360) + 360) % 360 / 360;
  if (s <= 0) {
    const v = Math.round(clamp(l, 0, 1) * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (tIn: number) => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ];
}

function hueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function extractPaletteFromPixels(pixels: Uint8ClampedArray): CoverPalette {
  const HUE_BUCKETS = 18;
  const bucketWeight = new Float32Array(HUE_BUCKETS);
  const bucketHueSin = new Float32Array(HUE_BUCKETS);
  const bucketHueCos = new Float32Array(HUE_BUCKETS);
  const bucketSatSum = new Float32Array(HUE_BUCKETS);

  let colorfulCount = 0;
  let validCount = 0;
  let warmBalance = 0;

  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3];
    if (a < 128) continue;
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const [h, s, l] = rgbToHsl(r, g, b);
    if (l < 0.07 || l > 0.95) continue;

    validCount++;
    warmBalance += r - b;

    if (s >= 0.16) {
      colorfulCount++;
      const bucket = Math.min(HUE_BUCKETS - 1, Math.floor((h / 360) * HUE_BUCKETS));
      const midWeight = 1 - Math.min(0.85, Math.abs(l - 0.5) * 1.45);
      const w = (0.28 + s * 0.72) * midWeight;
      const rad = (h * Math.PI) / 180;
      bucketWeight[bucket] += w;
      bucketHueSin[bucket] += Math.sin(rad) * w;
      bucketHueCos[bucket] += Math.cos(rad) * w;
      bucketSatSum[bucket] += s * w;
    }
  }

  // Handle genuine black-and-white / editorial grayscale cover art cleanly
  if (validCount === 0 || colorfulCount < Math.max(4, validCount * 0.06)) {
    const warmShift = validCount > 0 && warmBalance / validCount > 6;
    return warmShift
      ? {
          primary: [214, 198, 182],
          secondary: [168, 152, 140],
          highlight: [245, 238, 228],
          glow: [78, 66, 58],
          swatch: 'rgb(214, 198, 182)',
        }
      : {
          primary: [204, 210, 222],
          secondary: [148, 158, 174],
          highlight: [242, 245, 250],
          glow: [60, 66, 78],
          swatch: 'rgb(204, 210, 222)',
        };
  }

  let bestBucket = 0;
  for (let b = 1; b < HUE_BUCKETS; b++) {
    if (bucketWeight[b] > bucketWeight[bestBucket]) bestBucket = b;
  }

  const domHue =
    ((Math.atan2(bucketHueSin[bestBucket], bucketHueCos[bestBucket]) * 180) / Math.PI + 360) % 360;
  const domSat = bucketSatSum[bestBucket] / Math.max(0.0001, bucketWeight[bestBucket]);

  // Find distinct secondary color cluster from the cover photo (>= 35deg hue separation)
  let secondBucket = -1;
  let secondScore = 0;
  for (let b = 0; b < HUE_BUCKETS; b++) {
    if (b === bestBucket || bucketWeight[b] <= 0) continue;
    const candHue =
      ((Math.atan2(bucketHueSin[b], bucketHueCos[b]) * 180) / Math.PI + 360) % 360;
    if (hueDistance(domHue, candHue) >= 35 && bucketWeight[b] > secondScore) {
      secondScore = bucketWeight[b];
      secondBucket = b;
    }
  }

  const hasSecond = secondBucket >= 0 && secondScore >= bucketWeight[bestBucket] * 0.18;
  const secHue = hasSecond
    ? ((Math.atan2(bucketHueSin[secondBucket], bucketHueCos[secondBucket]) * 180) / Math.PI + 360) %
      360
    : (domHue + 34) % 360;
  const secSat = hasSecond
    ? bucketSatSum[secondBucket] / Math.max(0.0001, bucketWeight[secondBucket])
    : domSat * 0.92;

  // Normalize lightness into OLED sleep-friendly luminous bands
  const primary = hslToRgb(domHue, clamp(domSat, 0.54, 0.88), 0.62);
  const secondary = hslToRgb(secHue, clamp(secSat, 0.48, 0.84), 0.68);
  const highlight = hslToRgb(secHue, clamp(secSat * 0.9, 0.45, 0.88), 0.82);
  const glow = hslToRgb(domHue, clamp(domSat * 0.82, 0.42, 0.78), 0.25);

  return {
    primary,
    secondary,
    highlight,
    glow,
    swatch: `rgb(${primary[0]}, ${primary[1]}, ${primary[2]})`,
  };
}

function buildDeterministicSongPalette(thumbnailUrl?: string, videoId?: string): CoverPalette {
  const seedStr = `${videoId || ''}|${thumbnailUrl || 'litem'}`;
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hue1 = (h >>> 0) % 360;
  const hueOffset = 42 + ((h >>> 8) % 120);
  const hue2 = (hue1 + hueOffset) % 360;
  const primary = hslToRgb(hue1, 0.72, 0.62);
  const secondary = hslToRgb(hue2, 0.68, 0.66);
  const highlight = hslToRgb(hue2, 0.76, 0.8);
  const glow = hslToRgb(hue1, 0.64, 0.25);
  return {
    primary,
    secondary,
    highlight,
    glow,
    swatch: `rgb(${primary[0]}, ${primary[1]}, ${primary[2]})`,
  };
}

export function rgbToHex(rgb: RgbTriple): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

export function getInstantSongColorHex(thumbnailUrl?: string, videoId?: string): string {
  const cached = paletteCache.get(`${videoId || ''}|${thumbnailUrl || ''}`);
  if (cached) return rgbToHex(cached.primary);
  if (!videoId && !thumbnailUrl) return rgbToHex(DEFAULT_FALLBACK_PALETTE.primary);
  return rgbToHex(buildDeterministicSongPalette(thumbnailUrl, videoId).primary);
}

function buildSampleCandidates(thumbnailUrl?: string, videoId?: string): string[] {
  const urls: string[] = [];
  if (thumbnailUrl && thumbnailUrl.startsWith('/')) {
    urls.push(thumbnailUrl);
  }

  const params = new URLSearchParams();
  if (thumbnailUrl && thumbnailUrl.startsWith('https://')) {
    params.set('url', thumbnailUrl);
  }
  if (videoId) {
    params.set('videoId', videoId);
  }
  const qs = params.toString();
  if (qs) {
    urls.push(apiUrl(`/api/music/cover-sample?${qs}`));
  }

  // Direct CORS-friendly YouTube image endpoints (access-control-allow-origin: *)
  if (videoId && /^[a-zA-Z0-9_-]{4,32}$/.test(videoId)) {
    urls.push(`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`);
    urls.push(`https://i.ytimg.com/vi/${videoId}/default.jpg`);
  }

  if (thumbnailUrl && thumbnailUrl.startsWith('https://') && !urls.includes(thumbnailUrl)) {
    urls.push(thumbnailUrl);
  }

  return Array.from(new Set(urls));
}

function tryExtractImageUrl(url: string): Promise<CoverPalette | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    let settled = false;
    const finish = (val: CoverPalette | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const timeout = window.setTimeout(() => finish(null), 5000);

    img.onload = () => {
      window.clearTimeout(timeout);
      try {
        const size = 16;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const imageData = ctx.getImageData(0, 0, size, size);
        finish(extractPaletteFromPixels(imageData.data));
      } catch {
        finish(null);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timeout);
      finish(null);
    };

    img.src = url;
  });
}

function setBoundedCache(key: string, val: CoverPalette) {
  if (paletteCache.size >= MAX_PALETTE_CACHE) {
    const oldest = paletteCache.keys().next().value;
    if (oldest) paletteCache.delete(oldest);
  }
  paletteCache.set(key, val);
}

export function resolveCoverPalette(
  thumbnailUrl?: string,
  videoId?: string
): Promise<CoverPalette> {
  const candidates = buildSampleCandidates(thumbnailUrl, videoId);
  if (candidates.length === 0) {
    return Promise.resolve(
      videoId || thumbnailUrl
        ? buildDeterministicSongPalette(thumbnailUrl, videoId)
        : DEFAULT_FALLBACK_PALETTE
    );
  }

  const cacheKey = `${videoId || ''}|${thumbnailUrl || ''}`;
  const cached = paletteCache.get(cacheKey);
  if (cached) return Promise.resolve(cached);

  const pending = inFlightCache.get(cacheKey);
  if (pending) return pending;

  const task = (async () => {
    try {
      for (const candidateUrl of candidates) {
        const extracted = await tryExtractImageUrl(candidateUrl);
        if (extracted) {
          setBoundedCache(cacheKey, extracted);
          return extracted;
        }
      }
      const seeded = buildDeterministicSongPalette(thumbnailUrl, videoId);
      setBoundedCache(cacheKey, seeded);
      return seeded;
    } finally {
      inFlightCache.delete(cacheKey);
    }
  })();

  inFlightCache.set(cacheKey, task);
  return task;
}
