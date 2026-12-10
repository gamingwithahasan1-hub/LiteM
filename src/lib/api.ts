export const DEFAULT_ANDROID_SERVER_URL =
  'https://ais-pre-xyzguzisu4627ghqnwjxn6-829843555970.asia-southeast1.run.app';
export const DEFAULT_DEV_SERVER_URL =
  'https://ais-dev-xyzguzisu4627ghqnwjxn6-829843555970.asia-southeast1.run.app';

const SERVER_URL_STORAGE_KEY = 'litem_server_url';

export interface LiteMAndroidBridge {
  isNativeAudioSupported?: () => boolean;
  openExternalUrl?: (url: string) => void;
  playNativeTrack?: (
    videoId: string,
    quality: string,
    serverUrl: string,
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    accentColorHex: string,
    durationSec: number
  ) => void;
  setNativeQueue?: (queueJson: string) => void;
  updateNativeAppearance?: (accentColorHex: string) => void;
  syncExternalState?: (
    title: string,
    artist: string,
    album: string,
    playing: boolean,
    positionSec: number,
    durationSec: number,
    artworkUrl: string,
    accentColorHex: string
  ) => void;
  playTrack?: (
    url: string,
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    accentColorHex: string
  ) => void;
  pause?: () => void;
  resume?: () => void;
  seekTo?: (seconds: number) => void;
  setVolume?: (volume0to100: number) => void;
  stop?: () => void;
}

export function getAndroidBridge(): LiteMAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { LiteMAndroid?: LiteMAndroidBridge }).LiteMAndroid;
  return bridge ?? null;
}

export function isTauri(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
    __LITEM_DESKTOP__?: boolean;
  };
  if (Boolean(win.__LITEM_DESKTOP__ || win.__TAURI_INTERNALS__ || win.__TAURI__)) {
    return true;
  }
  const { protocol, hostname } = window.location;
  return (
    protocol === 'tauri:' ||
    hostname === 'tauri.localhost' ||
    hostname.endsWith('.tauri.localhost')
  );
}

export function isPackagedNativeShell(): boolean {
  if (typeof window === 'undefined') return false;
  if (getAndroidBridge() || isTauri()) return true;
  const { protocol, hostname } = window.location;
  return protocol === 'file:' || hostname === 'appassets.androidplatform.net';
}

export function isLowMemoryDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  if (typeof mem === 'number' && mem > 0 && mem <= 1) return true;
  return Boolean(getAndroidBridge());
}

export function getSavedServerUrl(): string {
  try {
    const raw = window.localStorage.getItem(SERVER_URL_STORAGE_KEY)?.trim() || '';
    if (!raw) return '';
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    // Ignore invalid URL
  }
  return '';
}

export function setSavedServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    try {
      window.localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    } catch {
      // Ignore storage error
    }
    return '';
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Server URL must start with https:// or http://');
  }
  const normalized = parsed.origin;
  try {
    window.localStorage.setItem(SERVER_URL_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage error
  }
  return normalized;
}

export function getApiBaseUrl(): string {
  const saved = getSavedServerUrl();
  if (saved) return saved;
  const envUrl = import.meta.env.VITE_API_BASE_URL?.trim();
  if (envUrl) return envUrl.replace(/\/+$/, '');
  if (typeof window !== 'undefined' && window.location) {
    const { protocol, hostname, origin } = window.location;
    // In standalone Tauri desktop .exe without a custom backend URL, use local relative/origin paths cleanly
    if (isTauri()) {
      return origin && (protocol === 'http:' || protocol === 'https:') ? origin : '';
    }
    // In web browser (AI Studio preview, dev localhost, production web host), hit same-origin Express API
    if (protocol === 'http:' || protocol === 'https:') {
      if (
        hostname !== 'tauri.localhost' &&
        !hostname.endsWith('.tauri.localhost') &&
        hostname !== 'appassets.androidplatform.net'
      ) {
        return origin;
      }
    }
    if (isPackagedNativeShell()) {
      return origin || DEFAULT_ANDROID_SERVER_URL;
    }
  }
  return '';
}

export function apiUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const base = getApiBaseUrl();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export async function safeFetchJson<T = unknown>(
  url: string,
  options?: RequestInit & { timeoutMs?: number }
): Promise<{ ok: boolean; data: T | null; status: number }> {
  const { timeoutMs, ...fetchOpts } = options ?? {};
  const controller = typeof timeoutMs === 'number' && timeoutMs > 0 ? new AbortController() : null;
  const timer =
    controller && timeoutMs
      ? globalThis.setTimeout(() => {
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    const res = await fetch(url, {
      ...fetchOpts,
      ...(controller ? { signal: fetchOpts.signal ?? controller.signal } : {}),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.toLowerCase().includes('application/json')) {
      return { ok: false, data: null, status: res.status };
    }
    const data = (await res.json()) as T;
    return { ok: true, data, status: res.status };
  } catch {
    return { ok: false, data: null, status: 0 };
  } finally {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
  }
}
