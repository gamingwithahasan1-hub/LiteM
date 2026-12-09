import { apiUrl, getSavedServerUrl, isTauri, safeFetchJson } from './api';
import type { HomeSection, MusicTrack } from '../types/music';

function formatDuration(sec: number): string {
  if (!sec || isNaN(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// Verified healthy CORS-enabled fallback APIs for standalone .exe / offline-server resilience
const PIPED_HOSTS = [
  'https://api.piped.private.coffee',
  'https://pipedapi.ducks.party',
];

function shouldTryLocalBackend(): boolean {
  // In standalone .exe without a user-configured backend URL, skip dead /api/* requests for instant load
  if (isTauri() && !getSavedServerUrl() && !import.meta.env.VITE_API_BASE_URL?.trim()) {
    return false;
  }
  return true;
}

interface PipedSearchItem {
  type?: string;
  url?: string;
  title?: string;
  uploaderName?: string;
  thumbnail?: string;
  duration?: number;
}

function mapPipedItemsToTracks(items: PipedSearchItem[], limit = 30): MusicTrack[] {
  const seen = new Set<string>();
  const out: MusicTrack[] = [];
  for (const it of items) {
    if (it.type && it.type !== 'stream') continue;
    const rawUrl = it.url || '';
    const match = rawUrl.match(/[?&]v=([A-Za-z0-9_-]{8,15})/);
    const vid = (match ? match[1] : rawUrl.replace('/watch?v=', '')).trim();
    if (!vid || vid.length < 8 || seen.has(vid)) continue;
    seen.add(vid);
    const durSec = it.duration && it.duration > 0 ? Math.round(it.duration) : 195;
    out.push({
      videoId: vid,
      title: it.title || 'Untitled Track',
      artist: it.uploaderName || 'Unknown Artist',
      album: '',
      thumbnail: it.thumbnail || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      durationSec: durSec,
      durationText: formatDuration(durSec),
    });
    if (out.length >= limit) break;
  }
  return out;
}

async function searchPipedFallback(
  query: string,
  filter: 'all' | 'song' | 'video' = 'all'
): Promise<MusicTrack[]> {
  const pipedFilter = filter === 'video' ? 'videos' : 'music_songs';
  for (const host of PIPED_HOSTS) {
    const url = `${host}/search?q=${encodeURIComponent(query)}&filter=${pipedFilter}`;
    const { ok, data } = await safeFetchJson<{ items?: PipedSearchItem[] }>(url);
    if (ok && data && Array.isArray(data.items) && data.items.length > 0) {
      const tracks = mapPipedItemsToTracks(data.items, 32);
      if (tracks.length > 0) return tracks;
    }
  }
  return [];
}

export async function searchTracksUnified(
  query: string,
  filter: 'all' | 'song' | 'video' = 'all'
): Promise<MusicTrack[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  if (shouldTryLocalBackend()) {
    const { ok, data } = await safeFetchJson<{ tracks?: MusicTrack[] }>(
      apiUrl(`/api/music/search?q=${encodeURIComponent(trimmed)}&filter=${filter}`)
    );
    if (ok && data && Array.isArray(data.tracks) && data.tracks.length > 0) {
      return data.tracks;
    }
  }

  return searchPipedFallback(trimmed, filter);
}

export async function fetchHomeFeedUnified(forceRefresh = false): Promise<HomeSection[]> {
  if (shouldTryLocalBackend()) {
    const { ok, data } = await safeFetchJson<{ sections?: HomeSection[] }>(
      apiUrl(forceRefresh ? '/api/music/home?refresh=1' : '/api/music/home')
    );
    if (ok && data && Array.isArray(data.sections) && data.sections.length > 0) {
      return data.sections;
    }
  }

  // Query real music shelves in parallel so Home tab shows rich curated music even standalone
  const [quickPicks, globalHits, chillMix] = await Promise.all([
    searchPipedFallback('top music hits', 'song'),
    searchPipedFallback('trending pop songs', 'song'),
    searchPipedFallback('lofi chill beats music', 'song'),
  ]);

  const sections: HomeSection[] = [];
  if (quickPicks.length > 0) sections.push({ title: 'Quick Picks', tracks: quickPicks.slice(0, 14) });
  if (globalHits.length > 0) sections.push({ title: 'Global Hits', tracks: globalHits.slice(0, 14) });
  if (chillMix.length > 0) sections.push({ title: 'Chill & Focus', tracks: chillMix.slice(0, 14) });
  if (sections.length > 0) return sections;

  // Last-resort trending feed fallback
  for (const host of PIPED_HOSTS) {
    const { ok, data } = await safeFetchJson<PipedSearchItem[]>(`${host}/trending?region=US`);
    if (ok && Array.isArray(data) && data.length > 0) {
      const tracks = mapPipedItemsToTracks(data, 24);
      if (tracks.length > 0) {
        return [
          { title: 'Top Hits & Trending', tracks: tracks.slice(0, 12) },
          { title: 'Popular Picks', tracks: tracks.slice(12, 24) },
        ];
      }
    }
  }

  return [];
}

export async function fetchPersonalizedUnified(
  topArtists: string[],
  excludeIds: string[] = []
): Promise<MusicTrack[]> {
  if (topArtists.length === 0) return [];

  if (shouldTryLocalBackend()) {
    const { ok, data } = await safeFetchJson<{ tracks?: MusicTrack[] }>(
      apiUrl('/api/music/personalized'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topArtists, excludeIds }),
      }
    );
    if (ok && data && Array.isArray(data.tracks) && data.tracks.length > 0) {
      return data.tracks;
    }
  }

  const results = await Promise.all(
    topArtists.slice(0, 2).map((artist) => searchPipedFallback(`${artist} top songs`, 'song'))
  );
  const excludeSet = new Set(excludeIds);
  const seen = new Set<string>();
  const combined: MusicTrack[] = [];
  for (const list of results) {
    for (const t of list) {
      if (!excludeSet.has(t.videoId) && !seen.has(t.videoId)) {
        seen.add(t.videoId);
        combined.push(t);
      }
    }
  }
  return combined.slice(0, 20);
}

export async function fetchAutoQueueUnified(params: {
  seedVideoIds: string[];
  topArtists: string[];
  excludeIds: string[];
  skipArtists: string[];
  seedTitle?: string;
  seedArtist?: string;
}): Promise<MusicTrack[]> {
  if (shouldTryLocalBackend()) {
    const { ok, data } = await safeFetchJson<{ tracks?: MusicTrack[] }>(
      apiUrl('/api/music/auto-queue'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seedVideoIds: params.seedVideoIds,
          topArtists: params.topArtists,
          excludeIds: params.excludeIds,
          skipArtists: params.skipArtists,
        }),
      }
    );
    if (ok && data && Array.isArray(data.tracks) && data.tracks.length > 0) {
      return data.tracks;
    }
  }

  const query =
    params.seedArtist && params.seedArtist !== 'Unknown Artist'
      ? `${params.seedArtist} mix songs`
      : params.topArtists[0]
        ? `${params.topArtists[0]} songs`
        : 'popular music hits';
  return searchPipedFallback(query, 'song');
}

export async function fetchUpNextUnified(
  videoId: string,
  fallbackArtist?: string
): Promise<MusicTrack[]> {
  if (!videoId) return [];

  if (shouldTryLocalBackend()) {
    const { ok, data } = await safeFetchJson<{ tracks?: MusicTrack[] }>(
      apiUrl(`/api/music/upnext/${encodeURIComponent(videoId)}`)
    );
    if (ok && data && Array.isArray(data.tracks) && data.tracks.length > 0) {
      return data.tracks;
    }
  }

  const query = fallbackArtist ? `${fallbackArtist} songs` : 'top music hits';
  return searchPipedFallback(query, 'song');
}

export async function fetchLyricsUnified(
  videoId: string,
  title?: string,
  artist?: string
): Promise<{ lyrics: string | null; source: string | null }> {
  if (shouldTryLocalBackend()) {
    const { ok, data } = await safeFetchJson<{ lyrics?: string | null; source?: string | null }>(
      apiUrl(`/api/music/lyrics/${encodeURIComponent(videoId)}`)
    );
    if (ok && data && data.lyrics) {
      return { lyrics: data.lyrics, source: data.source || 'YouTube Music' };
    }
  }

  if (title && artist) {
    const cleanArtist = artist.split(',')[0].trim();
    const { ok, data } = await safeFetchJson<{
      plainLyrics?: string;
      syncedLyrics?: string;
    }>(
      `https://lrclib.net/api/get?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(cleanArtist)}`
    );
    if (ok && data) {
      const text = data.plainLyrics || data.syncedLyrics;
      if (text) {
        return { lyrics: text, source: 'LRCLIB' };
      }
    }
  }

  return { lyrics: null, source: null };
}
