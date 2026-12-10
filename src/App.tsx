import {
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  Disc3,
  FastForward,
  Heart,
  Home,
  Library,
  ListMusic,
  LogOut,
  Mic2,
  Minimize2,
  Monitor,
  Moon,
  MoonStar,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Repeat1,
  Rewind,
  Search,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  Smartphone,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AndroidApkModal } from './components/AndroidApkModal';
import { Artwork } from './components/Artwork';
import { AudioEngine, type AudioEngineHandle, type NativeAuthResult } from './components/AudioEngine';
import { MiniPlayerView } from './components/MiniPlayerView';
import type { VisualizerPreset, VisualizerTheme } from './components/MusicVisualizer';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SleepModeView } from './components/SleepModeView';
import { TrackCard } from './components/TrackCard';
import { TrackRow } from './components/TrackRow';
import { WindowsDesktopModal } from './components/WindowsDesktopModal';
import { DesktopAuthModal } from './components/DesktopAuthModal';
import { isLowMemoryDevice, isPackagedNativeShell, isTauri } from './lib/api';
import {
  fetchAutoQueueUnified,
  fetchHomeFeedUnified,
  fetchLyricsUnified,
  fetchPersonalizedUnified,
  fetchUpNextUnified,
  searchTracksUnified,
} from './lib/musicClient';
import {
  cacheDelete,
  cacheGet,
  cacheSet,
  clearAllCache,
  getAutoCleanConfig,
  getCacheStats,
  runAutoCacheSweep,
  setAutoCleanConfig,
} from './lib/cache';
import { auth, googleProvider } from './lib/firebase';
import {
  addTrackToPlaylist,
  createUserPlaylist,
  deleteUserPlaylist,
  ensureUserProfile,
  fetchPlaylistTracks,
  fetchUserPlaylists,
  fetchUserTrackStats,
  recordTrackPlay,
  removeTrackFromPlaylist,
  toggleTrackLike,
  updateUserPreferences,
} from './lib/firestoreService';
import type {
  AudioQuality,
  HomeSection,
  MusicTrack,
  NavTab,
  RepeatMode,
  ThemeMode,
  TrackStat,
  UserPlaylist,
} from './types/music';

const CURATED_MIXES = [
  {
    id: 'deep-focus',
    title: 'Deep Focus',
    subtitle: 'Instrumental beats · Zero vocals',
    query: 'lofi instrumental study beats',
    image: '/src/assets/images/litem_focus_mix_1796465922179.jpg',
  },
  {
    id: 'night-drive',
    title: 'Night Drive',
    subtitle: 'Synthwave · Ambient electronic',
    query: 'synthwave chill night drive electronic',
    image: '/src/assets/images/litem_night_drive_1796465920494.jpg',
  },
  {
    id: 'acoustic-calm',
    title: 'Acoustic Calm',
    subtitle: 'Unplugged · Soft guitar & piano',
    query: 'acoustic chill guitar calm songs',
    image: '/src/assets/images/litem_acoustic_calm_1796465922602.jpg',
  },
];

const QUICK_SEARCH_TOPICS = [
  'Slowed + reverb',
  'Acoustic covers',
  'Lo-fi chill',
  'Synthwave',
  'Jazz',
  'Indie pop',
];

const HOME_MOOD_FILTERS = [
  { id: 'all', label: 'All', query: '' },
  { id: 'energize', label: 'Energize', query: 'upbeat energetic pop electronic hits' },
  { id: 'focus', label: 'Focus', query: 'lofi instrumental focus study beats' },
  { id: 'relax', label: 'Relax', query: 'chill acoustic calm evening songs' },
  { id: 'workout', label: 'Workout', query: 'workout gym hiphop phonk energy' },
  { id: 'covers', label: 'Slowed & Covers', query: 'slowed reverb acoustic cover' },
] as const;

type HomeMoodId = (typeof HOME_MOOD_FILTERS)[number]['id'];

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function statToTrack(stat: TrackStat): MusicTrack {
  return {
    videoId: stat.videoId,
    title: stat.title,
    artist: stat.artist,
    album: stat.album || '',
    thumbnail: stat.thumbnail || '',
    durationSec: stat.durationSec,
    durationText: formatTime(stat.durationSec),
  };
}

export default function App() {
  const engineRef = useRef<AudioEngineHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Auth & User State
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Preferences (auto-enable Eco defaults on <=1GB RAM / Android devices)
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [ecoMode, setEcoMode] = useState(() => isLowMemoryDevice());
  const [audioQuality, setAudioQuality] = useState<AudioQuality>(() =>
    isLowMemoryDevice() ? 'eco' : 'balanced'
  );

  // Navigation & UI
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [libraryTab, setLibraryTab] = useState<'liked' | 'history' | 'playlists'>('liked');
  const [rightDrawer, setRightDrawer] = useState<'none' | 'queue' | 'lyrics'>('none');
  const [miniMode, setMiniMode] = useState(false);
  const [sleepMode, setSleepMode] = useState(false);
  const [sleepVisualizerMode, setSleepVisualizerMode] = useState<VisualizerPreset>(() => {
    try {
      const saved = window.localStorage.getItem('litem_sleep_visualizer');
      if (
        saved === 'auto' ||
        saved === 'silk' ||
        saved === 'orb' ||
        saved === 'strings' ||
        saved === 'off'
      ) {
        return saved;
      }
      if (saved === 'bars' || saved === 'halo') return 'silk';
    } catch {
      // Ignore storage read errors
    }
    return 'auto';
  });
  const [sleepVisualizerTheme, setSleepVisualizerTheme] = useState<VisualizerTheme>(() => {
    try {
      const saved = window.localStorage.getItem('litem_sleep_viz_palette');
      if (
        saved === 'auto' ||
        saved === 'midnight' ||
        saved === 'aurora' ||
        saved === 'ember' ||
        saved === 'lunar'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage read errors
    }
    return 'auto';
  });
  const [winModalOpen, setWinModalOpen] = useState(false);
  const [androidModalOpen, setAndroidModalOpen] = useState(false);
  const [desktopAuthModalOpen, setDesktopAuthModalOpen] = useState(false);
  const [autoCleanEnabled, setAutoCleanEnabled] = useState(() => getAutoCleanConfig().enabled);
  const [cacheCap, setCacheCap] = useState(() => getAutoCleanConfig().maxDiskEntries);
  const [boostNotice, setBoostNotice] = useState<string | null>(null);
  const [cacheCount, setCacheCount] = useState<{ memoryItems: number; diskItems: number }>({
    memoryItems: 0,
    diskItems: 0,
  });

  // Catalog & Search
  const [homeSections, setHomeSections] = useState<HomeSection[]>([]);
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [homeMood, setHomeMood] = useState<HomeMoodId>('all');
  const [moodTracks, setMoodTracks] = useState<MusicTrack[]>([]);
  const [moodLoading, setMoodLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [personalizedTracks, setPersonalizedTracks] = useState<MusicTrack[]>([]);
  const [personalizedBasis, setPersonalizedBasis] = useState<string[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchFilter, setSearchFilter] = useState<'all' | 'song' | 'video'>('all');
  const [searchResults, setSearchResults] = useState<MusicTrack[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // User Library
  const [trackStats, setTrackStats] = useState<TrackStat[]>([]);
  const [playlists, setPlaylists] = useState<UserPlaylist[]>([]);
  const [selectedPlaylist, setSelectedPlaylist] = useState<UserPlaylist | null>(null);
  const [playlistTracks, setPlaylistTracks] = useState<MusicTrack[]>([]);
  const [newPlaylistName, setNewPlaylistName] = useState('');

  // Playback State
  const [currentTrack, setCurrentTrack] = useState<MusicTrack | null>(null);
  const [queue, setQueue] = useState<MusicTrack[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(80);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [playerNotice, setPlayerNotice] = useState<string | null>(null);
  const [lyricsData, setLyricsData] = useState<{
    videoId: string;
    lyrics: string | null;
    source: string | null;
    loading: boolean;
  }>({ videoId: '', lyrics: null, source: null, loading: false });

  const playedSecondsRef = useRef<{ sessionKey: string; accSec: number; recorded: boolean }>({
    sessionKey: '',
    accSec: 0,
    recorded: false,
  });
  const sessionPlayedIdsRef = useRef<Set<string>>(new Set());
  const skippedIdsRef = useRef<Set<string>>(new Set());
  const skipArtistCountsRef = useRef<Map<string, number>>(new Map());

  // Apply theme & Eco Mode classes to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    if (ecoMode) root.classList.add('eco-mode');
    else root.classList.remove('eco-mode');
  }, [ecoMode]);

  // Listen for Firebase Auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        try {
          const [profile, stats, userPlaylists] = await Promise.all([
            ensureUserProfile(nextUser),
            fetchUserTrackStats(nextUser.uid),
            fetchUserPlaylists(nextUser.uid),
          ]);
          setTheme(profile.theme);
          setEcoMode(profile.ecoMode);
          setAudioQuality(profile.audioQuality);
          setTrackStats(stats);
          setPlaylists(userPlaylists);
        } catch (err) {
          console.error('Failed loading user profile:', err);
        }
      } else {
        setTrackStats([]);
        setPlaylists([]);
        setSelectedPlaylist(null);
        setPlaylistTracks([]);
        setPersonalizedTracks([]);
        setPersonalizedBasis([]);
      }
    });
    return unsub;
  }, []);

  // Complete Firebase Auth redirect flow when fallback signInWithRedirect returns to app
  useEffect(() => {
    void getRedirectResult(auth)
      .then((res) => {
        if (res?.user) {
          setDesktopAuthModalOpen(false);
          setAuthError(null);
        }
      })
      .catch((err) => {
        console.warn('Redirect sign-in check notice:', err);
      });
  }, []);

  // Complete Android native deep-link Google auth if returned from system browser
  useEffect(() => {
    const applyNativeAuth = async (payload?: NativeAuthResult | null) => {
      if (!payload || (!payload.idToken && !payload.accessToken)) return;
      try {
        const credential = GoogleAuthProvider.credential(
          payload.idToken || null,
          payload.accessToken || null
        );
        window.__litemPendingNativeAuth = null;
        await signInWithCredential(auth, credential);
        setDesktopAuthModalOpen(false);
        setAuthError(null);
      } catch (err) {
        console.error('Native deep-link sign-in failed:', err);
      }
    };

    if (window.__litemPendingNativeAuth) {
      void applyNativeAuth(window.__litemPendingNativeAuth);
    }

    const onNativeAuth = (e: Event) => {
      const detail = (e as CustomEvent<NativeAuthResult>).detail;
      void applyNativeAuth(detail);
    };

    window.addEventListener('litem-native-auth', onNativeAuth);
    return () => window.removeEventListener('litem-native-auth', onNativeAuth);
  }, []);

  // Load YouTube Music Home Feed (with IndexedDB cache)
  const loadHomeFeed = useCallback(async (forceRefresh = false) => {
    setHomeLoading(true);
    setHomeError(null);
    if (!forceRefresh) {
      const cached = await cacheGet<HomeSection[]>('home_sections');
      if (cached && cached.length > 0) {
        setHomeSections(cached);
        setHomeLoading(false);
        return;
      }
    } else {
      await cacheDelete('home_sections');
    }
    try {
      const sections = await fetchHomeFeedUnified(forceRefresh);
      if (sections.length > 0) {
        setHomeSections(sections);
        void cacheSet('home_sections', sections, 15 * 60 * 1000);
      } else {
        throw new Error('Unable to load feed');
      }
    } catch (err) {
      setHomeError(err instanceof Error ? err.message : 'Unable to reach music service.');
    } finally {
      setHomeLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHomeFeed(false);
  }, [loadHomeFeed]);

  // Load interactive Home mood filter shelf
  const loadMoodTracks = useCallback(async (moodId: HomeMoodId, forceRefresh = false) => {
    if (moodId === 'all') {
      setMoodTracks([]);
      setMoodLoading(false);
      return;
    }
    const spec = HOME_MOOD_FILTERS.find((m) => m.id === moodId);
    if (!spec || !spec.query) return;

    const cacheKey = `mood_${moodId}`;
    setMoodLoading(true);
    if (!forceRefresh) {
      const cached = await cacheGet<MusicTrack[]>(cacheKey);
      if (cached && cached.length > 0) {
        setMoodTracks(cached);
        setMoodLoading(false);
        return;
      }
    } else {
      await cacheDelete(cacheKey);
    }

    try {
      const tracks = await searchTracksUnified(spec.query, 'all');
      setMoodTracks(tracks);
      if (tracks.length > 0) {
        void cacheSet(cacheKey, tracks, 15 * 60 * 1000);
      }
    } catch {
      // Ignore mood fetch error
    } finally {
      setMoodLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMoodTracks(homeMood, false);
  }, [homeMood, loadMoodTracks]);

  // Derived user listening insights
  const statsById = useMemo(() => {
    const map = new Map<string, TrackStat>();
    for (const s of trackStats) map.set(s.videoId, s);
    return map;
  }, [trackStats]);

  const likedTracks = useMemo(
    () => trackStats.filter((s) => s.liked).map(statToTrack),
    [trackStats]
  );

  const heavyRotation = useMemo(
    () =>
      [...trackStats]
        .filter((s) => s.playCount > 0)
        .sort((a, b) => b.playCount - a.playCount)
        .slice(0, 10),
    [trackStats]
  );

  const recentlyPlayed = useMemo(
    () =>
      [...trackStats]
        .filter((s) => s.playCount > 0)
        .sort(
          (a, b) => (b.lastPlayedAt?.getTime() || 0) - (a.lastPlayedAt?.getTime() || 0)
        )
        .slice(0, 10),
    [trackStats]
  );

  const topArtistsKey = useMemo(() => {
    if (trackStats.length === 0) return '';
    const counts = new Map<string, number>();
    for (const stat of trackStats) {
      if (stat.playCount <= 0 && !stat.liked) continue;
      const primaryArtist = stat.artist.split(',')[0].trim();
      if (!primaryArtist || primaryArtist === 'YouTube Music') continue;
      counts.set(primaryArtist, (counts.get(primaryArtist) || 0) + Math.max(1, stat.playCount));
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([artist]) => artist)
      .join('|');
  }, [trackStats]);

  // Fetch personalized Home tab recommendations based on top-played artists
  useEffect(() => {
    if (!user || !topArtistsKey) {
      setPersonalizedTracks([]);
      setPersonalizedBasis([]);
      return;
    }
    let active = true;
    const artists = topArtistsKey.split('|').filter(Boolean);
    setPersonalizedBasis(artists);

    async function loadPersonalized() {
      const cacheKey = `pers_${topArtistsKey}`;
      const cached = await cacheGet<MusicTrack[]>(cacheKey);
      if (cached && cached.length > 0 && active) {
        setPersonalizedTracks(cached);
        return;
      }
      try {
        const tracks = await fetchPersonalizedUnified(artists, []);
        if (!active) return;
        setPersonalizedTracks(tracks);
        if (tracks.length > 0) {
          void cacheSet(cacheKey, tracks, 15 * 60 * 1000);
        }
      } catch {
        // Silent fallback to standard feed
      }
    }
    void loadPersonalized();
    return () => {
      active = false;
    };
  }, [user, topArtistsKey]);

  // Debounced Search
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearchError(null);
      return;
    }

    let active = true;
    const timer = window.setTimeout(async () => {
      setSearchLoading(true);
      setSearchError(null);
      const cacheKey = `search_${searchFilter}_${trimmed.toLowerCase()}`;
      const cached = await cacheGet<MusicTrack[]>(cacheKey);
      if (cached && active) {
        setSearchResults(cached);
        setSearchLoading(false);
        return;
      }
      try {
        const tracks = await searchTracksUnified(trimmed, searchFilter);
        if (!active) return;
        if (tracks.length > 0) {
          setSearchResults(tracks);
          void cacheSet(cacheKey, tracks, 10 * 60 * 1000);
        } else {
          setSearchError('No matching tracks found. Try a different query.');
        }
      } catch {
        if (active) setSearchError('Search could not be completed. Check connection.');
      } finally {
        if (active) setSearchLoading(false);
      }
    }, 320);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [searchQuery, searchFilter]);

  // Load cache stats when opening Settings
  useEffect(() => {
    if (activeTab === 'settings') {
      void getCacheStats().then(setCacheCount);
    }
  }, [activeTab]);

  // Automatic idle cache clearer (paused during ultra-lite Sleep Mode)
  useEffect(() => {
    if (!autoCleanEnabled || sleepMode) return;
    const executeSweep = () => {
      void runAutoCacheSweep(false).then((res) => {
        setCacheCount({ memoryItems: res.memoryItems, diskItems: res.diskItems });
      });
    };
    const initialTimer = window.setTimeout(executeSweep, 4500);
    const periodicTimer = window.setInterval(executeSweep, 5 * 60 * 1000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(periodicTimer);
    };
  }, [autoCleanEnabled, cacheCap, sleepMode]);

  const handleBoostPerformance = useCallback(async () => {
    if (activeTab !== 'search' && searchResults.length > 0) {
      setSearchResults([]);
    }
    const result = await runAutoCacheSweep(true);
    setCacheCount({ memoryItems: result.memoryItems, diskItems: result.diskItems });
    const msg =
      result.removedCount > 0
        ? `Trimmed ${result.removedCount} cached entries · ${result.diskItems} active`
        : `Memory optimized · ${result.diskItems} active entries`;
    setBoostNotice(msg);
    setPlayerNotice(msg);
    window.setTimeout(() => {
      setBoostNotice(null);
      setPlayerNotice(null);
    }, 2800);
  }, [activeTab, searchResults.length]);

  useEffect(() => {
    const win = window as unknown as { __litemBoostMemory?: () => void };
    win.__litemBoostMemory = () => {
      setSearchResults([]);
      void runAutoCacheSweep(true).then((res) => {
        setCacheCount({ memoryItems: res.memoryItems, diskItems: res.diskItems });
      });
    };
    return () => {
      delete win.__litemBoostMemory;
    };
  }, []);

  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const tasks: Promise<unknown>[] = [loadHomeFeed(true)];

      if (homeMood !== 'all') {
        tasks.push(loadMoodTracks(homeMood, true));
      }

      if (user && topArtistsKey) {
        const artists = topArtistsKey.split('|').filter(Boolean);
        const persKey = `pers_${topArtistsKey}`;
        tasks.push(
          cacheDelete(persKey).then(async () => {
            const tracks = await fetchPersonalizedUnified(artists, []);
            setPersonalizedTracks(tracks);
            if (tracks.length > 0) void cacheSet(persKey, tracks, 15 * 60 * 1000);
          })
        );
      }

      if (activeTab === 'search' && searchQuery.trim()) {
        const trimmed = searchQuery.trim();
        const sKey = `search_${searchFilter}_${trimmed.toLowerCase()}`;
        tasks.push(
          cacheDelete(sKey).then(async () => {
            setSearchLoading(true);
            try {
              const tracks = await searchTracksUnified(trimmed, searchFilter);
              setSearchResults(tracks);
              if (tracks.length > 0) void cacheSet(sKey, tracks, 10 * 60 * 1000);
            } finally {
              setSearchLoading(false);
            }
          })
        );
      }

      if (user && activeTab === 'library') {
        tasks.push(
          Promise.all([fetchUserTrackStats(user.uid), fetchUserPlaylists(user.uid)]).then(
            ([stats, pls]) => {
              setTrackStats(stats);
              setPlaylists(pls);
            }
          )
        );
      }

      if (activeTab === 'settings') {
        tasks.push(getCacheStats().then(setCacheCount));
      }

      await Promise.allSettled(tasks);
      setPlayerNotice('Feed refreshed');
      window.setTimeout(() => setPlayerNotice(null), 2000);
    } finally {
      setRefreshing(false);
    }
  }, [
    activeTab,
    homeMood,
    loadHomeFeed,
    loadMoodTracks,
    refreshing,
    searchFilter,
    searchQuery,
    topArtistsKey,
    user,
  ]);

  const rememberSessionTrack = useCallback((videoId: string) => {
    const set = sessionPlayedIdsRef.current;
    set.add(videoId);
    if (set.size > 120) {
      const oldest = set.values().next().value;
      if (oldest) set.delete(oldest);
    }
  }, []);

  // Personalized Auto-Choice Radio Queue engine (blends current track + heavy rotation + likes + history - skips)
  const hydrateSmartQueue = useCallback(
    async (primaryVideoId: string, replaceQueue = false, autoStartNext = false) => {
      const seedCandidates = [
        primaryVideoId,
        heavyRotation.find((s) => s.videoId !== primaryVideoId)?.videoId,
        likedTracks.find((t) => t.videoId !== primaryVideoId)?.videoId,
        recentlyPlayed.find((s) => s.videoId !== primaryVideoId)?.videoId,
      ].filter((id): id is string => Boolean(id));

      const seedVideoIds = Array.from(new Set(seedCandidates)).slice(0, 3);
      const topArtists = topArtistsKey.split('|').filter(Boolean);
      const skipArtists = [...skipArtistCountsRef.current.entries()]
        .filter(([, count]) => count >= 2)
        .map(([artist]) => artist);
      const excludeIds = Array.from(
        new Set([
          primaryVideoId,
          ...sessionPlayedIdsRef.current,
          ...skippedIdsRef.current,
        ])
      ).slice(0, 100);

      const excludeSet = new Set(excludeIds);
      const skipArtistSet = new Set(skipArtists);

      const applyCandidates = (rawTracks: MusicTrack[]) => {
        const filtered = rawTracks.filter((t) => {
          if (excludeSet.has(t.videoId)) return false;
          const primaryArtist = t.artist.split(',')[0].trim().toLowerCase();
          return !skipArtistSet.has(primaryArtist);
        });
        if (filtered.length === 0) return false;

        if (autoStartNext) {
          const [first, ...rest] = filtered;
          rememberSessionTrack(first.videoId);
          playedSecondsRef.current = {
            sessionKey: `${first.videoId}_${Date.now()}`,
            accSec: 0,
            recorded: false,
          };
          setCurrentTrack(first);
          setCurrentTime(0);
          setDuration(first.durationSec || 0);
          setIsPlaying(true);
          setQueue(rest.slice(0, 30));
          return true;
        }

        setQueue((prev) => {
          if (replaceQueue) return filtered.slice(0, 30);
          const existingIds = new Set(prev.map((t) => t.videoId));
          const merged = [
            ...prev,
            ...filtered.filter((t) => !existingIds.has(t.videoId)),
          ];
          return merged.slice(0, 30);
        });
        return true;
      };

      const cacheKey = `autoq_${seedVideoIds.join('_')}_${topArtists.slice(0, 2).join('_')}`;
      const cached = await cacheGet<MusicTrack[]>(cacheKey);
      if (cached && cached.length > 0) {
        const remainingEnough = cached.filter((t) => !excludeSet.has(t.videoId));
        if (remainingEnough.length >= 6 && applyCandidates(remainingEnough)) {
          return;
        }
      }

      try {
        const tracks = await fetchAutoQueueUnified({
          seedVideoIds,
          topArtists,
          excludeIds,
          skipArtists,
        });
        if (tracks.length > 0) {
          void cacheSet(cacheKey, tracks, 15 * 60 * 1000);
          if (applyCandidates(tracks)) return;
        }
      } catch {
        // Fall through to single-seed upnext
      }

      try {
        const tracks = await fetchUpNextUnified(primaryVideoId, topArtists[0]);
        if (tracks.length > 0) {
          applyCandidates(tracks);
        }
      } catch {
        // Ignore radio fetch errors
      }
    },
    [heavyRotation, likedTracks, recentlyPlayed, rememberSessionTrack, topArtistsKey]
  );

  const playTrack = useCallback(
    (track: MusicTrack, contextList?: MusicTrack[]) => {
      if (currentTrack?.videoId === track.videoId) {
        if (isPlaying) engineRef.current?.pause();
        else engineRef.current?.play();
        return;
      }

      rememberSessionTrack(track.videoId);
      playedSecondsRef.current = {
        sessionKey: `${track.videoId}_${Date.now()}`,
        accSec: 0,
        recorded: false,
      };
      setCurrentTrack(track);
      setCurrentTime(0);
      setDuration(track.durationSec || 0);
      setIsPlaying(true);

      if (contextList && contextList.length > 0) {
        const idx = contextList.findIndex((t) => t.videoId === track.videoId);
        const upcoming = idx >= 0 ? contextList.slice(idx + 1) : contextList;
        setQueue(upcoming);
        if (upcoming.length < 4) {
          void hydrateSmartQueue(track.videoId, false);
        }
      } else {
        setQueue([]);
        void hydrateSmartQueue(track.videoId, true);
      }
    },
    [currentTrack?.videoId, hydrateSmartQueue, isPlaying, rememberSessionTrack]
  );

  const advanceTrack = useCallback(
    (isAutoEnded: boolean) => {
      if (!currentTrack) return;
      if (repeat === 'one' && isAutoEnded) {
        engineRef.current?.seekTo(0);
        engineRef.current?.play();
        return;
      }

      // Learn from early manual skips so similar/disliked artists aren't re-suggested
      let workingQueue = queue;
      if (!isAutoEnded && currentTime > 0 && currentTime < 18) {
        skippedIdsRef.current.add(currentTrack.videoId);
        const primaryArtist = currentTrack.artist.split(',')[0].trim().toLowerCase();
        if (primaryArtist && primaryArtist !== 'youtube music') {
          const nextCount = (skipArtistCountsRef.current.get(primaryArtist) || 0) + 1;
          skipArtistCountsRef.current.set(primaryArtist, nextCount);
          if (nextCount >= 2) {
            workingQueue = queue.filter(
              (t) => t.artist.split(',')[0].trim().toLowerCase() !== primaryArtist
            );
          }
        }
      }

      if (workingQueue.length === 0) {
        void hydrateSmartQueue(currentTrack.videoId, true, true);
        return;
      }

      const nextIndex = shuffle && !sleepMode ? Math.floor(Math.random() * workingQueue.length) : 0;
      const nextTrack = workingQueue[nextIndex];
      const remaining = workingQueue.filter((_, i) => i !== nextIndex);
      setQueue(remaining);
      if (remaining.length < 5) {
        void hydrateSmartQueue(nextTrack.videoId, false);
      }
      rememberSessionTrack(nextTrack.videoId);
      playedSecondsRef.current = {
        sessionKey: `${nextTrack.videoId}_${Date.now()}`,
        accSec: 0,
        recorded: false,
      };
      setCurrentTrack(nextTrack);
      setCurrentTime(0);
      setDuration(nextTrack.durationSec || 0);
      setIsPlaying(true);
    },
    [
      currentTime,
      currentTrack,
      hydrateSmartQueue,
      queue,
      rememberSessionTrack,
      repeat,
      shuffle,
      sleepMode,
    ]
  );

  const enterSleepMode = useCallback(async () => {
    setSleepMode(true);
    setMiniMode(false);
    setRightDrawer('none');
    setWinModalOpen(false);

    if (currentTrack) {
      if (!isPlaying) {
        engineRef.current?.play();
      }
      void hydrateSmartQueue(currentTrack.videoId, true);
      return;
    }

    let seed: MusicTrack | null =
      (heavyRotation[0] ? statToTrack(heavyRotation[0]) : null) ||
      (recentlyPlayed[0] ? statToTrack(recentlyPlayed[0]) : null) ||
      likedTracks[0] ||
      personalizedTracks[0] ||
      homeSections[0]?.tracks[0] ||
      null;

    if (!seed) {
      try {
        const sections = await fetchHomeFeedUnified(false);
        seed = sections[0]?.tracks[0] || null;
      } catch {
        // Ignore network failure
      }
    }

    if (seed) {
      rememberSessionTrack(seed.videoId);
      playedSecondsRef.current = {
        sessionKey: `${seed.videoId}_${Date.now()}`,
        accSec: 0,
        recorded: false,
      };
      setCurrentTrack(seed);
      setCurrentTime(0);
      setDuration(seed.durationSec || 0);
      setIsPlaying(true);
      setQueue([]);
      void hydrateSmartQueue(seed.videoId, true);
    }
  }, [
    currentTrack,
    heavyRotation,
    homeSections,
    hydrateSmartQueue,
    isPlaying,
    likedTracks,
    personalizedTracks,
    recentlyPlayed,
    rememberSessionTrack,
  ]);

  const playPrev = useCallback(() => {
    if (!currentTrack) return;
    if (currentTime > 4) {
      engineRef.current?.seekTo(0);
      return;
    }
    const prevStat = recentlyPlayed.find((s) => s.videoId !== currentTrack.videoId);
    if (prevStat) {
      playTrack(statToTrack(prevStat));
    } else {
      engineRef.current?.seekTo(0);
    }
  }, [currentTime, currentTrack, playTrack, recentlyPlayed]);

  // Record play to Firestore once the listener stays on the track for >= 8 seconds
  const handleTimeUpdate = useCallback(
    (cur: number, dur: number) => {
      setCurrentTime(cur);
      if (dur > 0) setDuration(dur);

      if (!user || !currentTrack) return;
      const tracker = playedSecondsRef.current;
      if (tracker.recorded || !tracker.sessionKey.startsWith(currentTrack.videoId)) return;

      tracker.accSec += 1;
      if (tracker.accSec >= 8 || (dur > 0 && cur >= dur * 0.6)) {
        tracker.recorded = true;
        void recordTrackPlay(user.uid, currentTrack)
          .then((nextCount) => {
            setTrackStats((prev) => {
              const existingIdx = prev.findIndex((s) => s.videoId === currentTrack.videoId);
              const now = new Date();
              if (existingIdx >= 0) {
                const updated = [...prev];
                updated[existingIdx] = {
                  ...updated[existingIdx],
                  playCount: nextCount,
                  lastPlayedAt: now,
                  updatedAt: now,
                };
                return updated;
              }
              return [
                {
                  ownerId: user.uid,
                  videoId: currentTrack.videoId,
                  title: currentTrack.title,
                  artist: currentTrack.artist,
                  album: currentTrack.album,
                  thumbnail: currentTrack.thumbnail,
                  durationSec: currentTrack.durationSec,
                  playCount: nextCount,
                  liked: false,
                  lastPlayedAt: now,
                  createdAt: now,
                  updatedAt: now,
                },
                ...prev,
              ];
            });
          })
          .catch(() => {});
      }
    },
    [currentTrack, user]
  );

  // Keyboard shortcuts (restricted in ultra-lite Sleep Mode to Space & Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (sleepMode) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setSleepMode(false);
        } else if (e.code === 'Space' && currentTrack) {
          e.preventDefault();
          if (isPlaying) engineRef.current?.pause();
          else engineRef.current?.play();
        }
        return;
      }

      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if (e.key === '/' && !isTyping) {
        e.preventDefault();
        setActiveTab('search');
        window.setTimeout(() => searchInputRef.current?.focus(), 20);
        return;
      }

      if (isTyping) return;

      if (e.code === 'Space' && currentTrack) {
        e.preventDefault();
        if (isPlaying) engineRef.current?.pause();
        else engineRef.current?.play();
      } else if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setMiniMode((prev) => !prev);
      } else if (e.key === 'ArrowRight' && currentTrack) {
        e.preventDefault();
        engineRef.current?.seekTo(currentTime + 10);
      } else if (e.key === 'ArrowLeft' && currentTrack) {
        e.preventDefault();
        engineRef.current?.seekTo(Math.max(0, currentTime - 10));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentTime, currentTrack, isPlaying, sleepMode]);

  // Fetch lyrics lazily when Lyrics drawer is open
  useEffect(() => {
    if (rightDrawer !== 'lyrics' || !currentTrack) return;
    if (lyricsData.videoId === currentTrack.videoId && !lyricsData.loading) return;

    let active = true;
    const vid = currentTrack.videoId;
    setLyricsData({ videoId: vid, lyrics: null, source: null, loading: true });

    async function loadLyrics() {
      const cached = await cacheGet<{ lyrics: string | null; source: string | null }>(
        `lyrics_${vid}`
      );
      if (cached && active) {
        setLyricsData({ videoId: vid, ...cached, loading: false });
        return;
      }
      try {
        const payload = await fetchLyricsUnified(vid, currentTrack?.title, currentTrack?.artist);
        if (!active) return;
        void cacheSet(`lyrics_${vid}`, payload, 24 * 60 * 60 * 1000);
        setLyricsData({ videoId: vid, ...payload, loading: false });
      } catch {
        if (active) setLyricsData({ videoId: vid, lyrics: null, source: null, loading: false });
      }
    }
    void loadLyrics();
    return () => {
      active = false;
    };
  }, [currentTrack, lyricsData.loading, lyricsData.videoId, rightDrawer]);

  const handleSignIn = async () => {
    // In Tauri desktop .exe or packaged shells, use direct in-app desktop auth flow
    if (isTauri() || isPackagedNativeShell()) {
      setDesktopAuthModalOpen(true);
      return;
    }

    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      const errCode = (err as { code?: string })?.code || '';
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn('Google sign-in attempt notice:', errCode, errMsg);

      if (
        errCode === 'auth/popup-blocked' ||
        errCode === 'auth/unauthorized-domain' ||
        errCode === 'auth/operation-not-supported-in-this-environment' ||
        errMsg.toLowerCase().includes('popup') ||
        errMsg.toLowerCase().includes('unauthorized')
      ) {
        // Automatically switch to Desktop Auth Modal without blocking user
        setDesktopAuthModalOpen(true);
      } else if (!errMsg.includes('popup-closed')) {
        setAuthError(errMsg || 'Google sign-in could not be completed. Please try again.');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  const handleToggleLike = async (track: MusicTrack) => {
    if (!user) {
      setPlayerNotice('Sign in with Google to save liked songs.');
      window.setTimeout(() => setPlayerNotice(null), 2600);
      return;
    }
    const currentLiked = statsById.get(track.videoId)?.liked ?? false;
    const nextLiked = !currentLiked;

    setTrackStats((prev) => {
      const idx = prev.findIndex((s) => s.videoId === track.videoId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], liked: nextLiked };
        return copy;
      }
      return [
        {
          ownerId: user.uid,
          videoId: track.videoId,
          title: track.title,
          artist: track.artist,
          album: track.album,
          thumbnail: track.thumbnail,
          durationSec: track.durationSec,
          playCount: 0,
          liked: nextLiked,
          lastPlayedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        ...prev,
      ];
    });

    try {
      await toggleTrackLike(user.uid, track, nextLiked);
    } catch {
      // Revert silently if write fails
    }
  };

  const handleAddToQueue = (track: MusicTrack) => {
    if (!currentTrack) {
      playTrack(track);
      return;
    }
    setQueue((prev) => {
      if (prev.some((t) => t.videoId === track.videoId)) return prev;
      return [...prev, track];
    });
    setPlayerNotice(`Added "${track.title}" to queue.`);
    window.setTimeout(() => setPlayerNotice(null), 2000);
  };

  const handlePlayFromQueue = useCallback(
    (index: number) => {
      const chosen = queue[index];
      if (!chosen) return;
      const remaining = queue.slice(index + 1);
      setQueue(remaining);
      if (remaining.length < 5) {
        void hydrateSmartQueue(chosen.videoId, false);
      }
      rememberSessionTrack(chosen.videoId);
      playedSecondsRef.current = {
        sessionKey: `${chosen.videoId}_${Date.now()}`,
        accSec: 0,
        recorded: false,
      };
      setCurrentTrack(chosen);
      setCurrentTime(0);
      setDuration(chosen.durationSec || 0);
      setIsPlaying(true);
    },
    [hydrateSmartQueue, queue, rememberSessionTrack]
  );

  const handleRemoveFromQueue = useCallback((index: number) => {
    setQueue((prev) => {
      const target = prev[index];
      if (target) {
        skippedIdsRef.current.add(target.videoId);
      }
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  const handleReorderQueue = useCallback((fromIndex: number, toIndex: number) => {
    setQueue((prev) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, []);

  const handleInsertToQueue = useCallback(
    (track: MusicTrack, index?: number) => {
      if (!currentTrack) {
        playTrack(track);
        return;
      }
      setQueue((prev) => {
        const filtered = prev.filter((t) => t.videoId !== track.videoId);
        if (typeof index === 'number' && index >= 0 && index <= filtered.length) {
          const copy = [...filtered];
          copy.splice(index, 0, track);
          return copy;
        }
        return [...filtered, track];
      });
    },
    [currentTrack, playTrack]
  );

  const handleCreatePlaylistByName = async (name: string): Promise<UserPlaylist | null> => {
    const trimmed = name.trim();
    if (!user || !trimmed) {
      if (!user) {
        setPlayerNotice('Sign in with Google to create playlists.');
        window.setTimeout(() => setPlayerNotice(null), 2400);
      }
      return null;
    }
    const created = await createUserPlaylist(user.uid, trimmed);
    setPlaylists((prev) => [created, ...prev]);
    setPlayerNotice(`Created "${created.name}".`);
    window.setTimeout(() => setPlayerNotice(null), 2000);
    return created;
  };

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) return;
    await handleCreatePlaylistByName(newPlaylistName);
    setNewPlaylistName('');
  };

  const handleOpenPlaylist = async (pl: UserPlaylist) => {
    if (!user) return;
    setSelectedPlaylist(pl);
    setActiveTab('library');
    setLibraryTab('playlists');
    const tracks = await fetchPlaylistTracks(user.uid, pl.id);
    setPlaylistTracks(tracks);
  };

  const handleAddToPlaylist = async (playlistId: string, track: MusicTrack) => {
    if (!user) return;
    const added = await addTrackToPlaylist(user.uid, playlistId, track);
    if (added) {
      setPlaylists((prev) =>
        prev.map((p) => (p.id === playlistId ? { ...p, trackCount: p.trackCount + 1 } : p))
      );
      if (selectedPlaylist?.id === playlistId) {
        setPlaylistTracks((prev) => [...prev, track]);
      }
      setPlayerNotice('Added track to playlist.');
      window.setTimeout(() => setPlayerNotice(null), 2000);
    }
  };

  const handleRemoveFromPlaylist = async (videoId: string) => {
    if (!user || !selectedPlaylist) return;
    await removeTrackFromPlaylist(user.uid, selectedPlaylist.id, videoId);
    setPlaylistTracks((prev) => prev.filter((t) => t.videoId !== videoId));
    setPlaylists((prev) =>
      prev.map((p) =>
        p.id === selectedPlaylist.id
          ? { ...p, trackCount: Math.max(0, p.trackCount - 1) }
          : p
      )
    );
  };

  const handleDeletePlaylist = async (playlistId: string) => {
    if (!user) return;
    await deleteUserPlaylist(user.uid, playlistId);
    setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
    if (selectedPlaylist?.id === playlistId) {
      setSelectedPlaylist(null);
      setPlaylistTracks([]);
    }
  };

  const handleLaunchMix = async (mixQuery: string) => {
    setPlayerNotice('Loading mix...');
    try {
      const cacheKey = `search_${mixQuery.toLowerCase()}`;
      let tracks: MusicTrack[] = (await cacheGet<MusicTrack[]>(cacheKey)) ?? [];
      if (tracks.length === 0) {
        const fetched = await searchTracksUnified(mixQuery, 'all');
        tracks = fetched;
        if (fetched.length > 0) void cacheSet(cacheKey, fetched, 10 * 60 * 1000);
      }
      if (tracks.length > 0) {
        playTrack(tracks[0], tracks);
        setPlayerNotice(null);
      } else {
        setPlayerNotice('No tracks found for this mix.');
      }
    } catch {
      setPlayerNotice('Could not start mix right now.');
    }
  };

  const updatePref = (
    patch: Partial<{ theme: ThemeMode; ecoMode: boolean; audioQuality: AudioQuality }>
  ) => {
    if (patch.theme) setTheme(patch.theme);
    if (typeof patch.ecoMode === 'boolean') setEcoMode(patch.ecoMode);
    if (patch.audioQuality) setAudioQuality(patch.audioQuality);
    if (user) {
      void updateUserPreferences(user.uid, patch).catch(() => {});
    }
  };

  const currentLiked = currentTrack ? statsById.get(currentTrack.videoId)?.liked ?? false : false;
  const effectiveVolume = muted ? 0 : volume;
  const safeDuration = Math.max(1, duration);
  const progressPct = Math.min(100, Math.max(0, (currentTime / safeDuration) * 100));

  const quickPickTracks = useMemo(() => {
    if (user && recentlyPlayed.length > 0) {
      return recentlyPlayed.slice(0, 6).map(statToTrack);
    }
    if (user && heavyRotation.length > 0) {
      return heavyRotation.slice(0, 6).map(statToTrack);
    }
    return (homeSections[0]?.tracks || []).slice(0, 6);
  }, [heavyRotation, homeSections, recentlyPlayed, user]);

  const miniSuggestedTracks = useMemo(() => {
    const seen = new Set<string>();
    const combined: MusicTrack[] = [];
    const pushUnique = (list: MusicTrack[]) => {
      for (const item of list) {
        if (!item?.videoId || seen.has(item.videoId)) continue;
        seen.add(item.videoId);
        combined.push(item);
        if (combined.length >= 24) return true;
      }
      return false;
    };
    if (!pushUnique(likedTracks)) {
      if (!pushUnique(recentlyPlayed.map(statToTrack))) {
        if (!pushUnique(personalizedTracks)) {
          pushUnique(homeSections.flatMap((s) => s.tracks));
        }
      }
    }
    return combined;
  }, [homeSections, likedTracks, personalizedTracks, recentlyPlayed]);

  return (
    <div
      className={
        sleepMode
          ? 'h-screen flex flex-col bg-black text-neutral-300 overflow-hidden'
          : 'h-screen flex flex-col bg-[#F1F3F5] text-[#0F172A] dark:bg-black dark:text-[#F4F5F7] overflow-hidden'
      }
    >
      <AudioEngine
        ref={engineRef}
        track={currentTrack}
        queue={queue}
        quality={audioQuality}
        volume={effectiveVolume}
        isPlaying={isPlaying}
        onTimeUpdate={handleTimeUpdate}
        onPlayStateChange={setIsPlaying}
        onEnded={() => advanceTrack(true)}
        onNext={() => advanceTrack(false)}
        onPrev={playPrev}
        onSyncNativeTrack={(videoId, playing, curSec, durSec) => {
          setIsPlaying(playing);
          if (durSec > 0) setDuration(durSec);
          if (curSec >= 0) setCurrentTime(curSec);
          if (currentTrack?.videoId !== videoId) {
            const match =
              queue.find((t) => t.videoId === videoId) ||
              likedTracks.find((t) => t.videoId === videoId) ||
              miniSuggestedTracks.find((t) => t.videoId === videoId) ||
              homeSections.flatMap((s) => s.tracks).find((t) => t.videoId === videoId) ||
              recentlyPlayed.map(statToTrack).find((t) => t.videoId === videoId) ||
              heavyRotation.map(statToTrack).find((t) => t.videoId === videoId);
            if (match) {
              setCurrentTrack(match);
              const qIdx = queue.findIndex((t) => t.videoId === videoId);
              if (qIdx >= 0) {
                setQueue((prev) => prev.slice(qIdx + 1));
              }
            }
          }
        }}
        onStatusMessage={setPlayerNotice}
      />

      {sleepMode ? (
        <SleepModeView
          track={currentTrack}
          isPlaying={isPlaying}
          volume={effectiveVolume}
          notice={playerNotice}
          visualizerMode={sleepVisualizerMode}
          visualizerTheme={sleepVisualizerTheme}
          onSelectVisualizerMode={(mode) => {
            setSleepVisualizerMode(mode);
            try {
              window.localStorage.setItem('litem_sleep_visualizer', mode);
            } catch {
              // Ignore storage write errors
            }
          }}
          onSelectVisualizerTheme={(theme) => {
            setSleepVisualizerTheme(theme);
            try {
              window.localStorage.setItem('litem_sleep_viz_palette', theme);
            } catch {
              // Ignore storage write errors
            }
          }}
          getFrequencyData={(target) => engineRef.current?.getFrequencyData(target) ?? 'paused'}
          onTogglePlay={() => {
            if (isPlaying) engineRef.current?.pause();
            else engineRef.current?.play();
          }}
          onNext={() => advanceTrack(false)}
          onExit={() => setSleepMode(false)}
        />
      ) : miniMode ? (
        <MiniPlayerView
          track={currentTrack}
          isPlaying={isPlaying}
          isLiked={currentLiked}
          currentTime={currentTime}
          duration={duration}
          volume={volume}
          muted={muted}
          shuffle={shuffle}
          repeat={repeat}
          notice={playerNotice}
          queue={queue}
          suggestedTracks={miniSuggestedTracks}
          playlists={playlists}
          canSaveToLibrary={Boolean(user)}
          isTrackLiked={(vid) => statsById.get(vid)?.liked ?? false}
          onExpand={() => setMiniMode(false)}
          onSleepMode={() => void enterSleepMode()}
          onTogglePlay={() => {
            if (isPlaying) engineRef.current?.pause();
            else engineRef.current?.play();
          }}
          onPrev={playPrev}
          onNext={() => advanceTrack(false)}
          onSeek={(sec) => {
            setCurrentTime(sec);
            engineRef.current?.seekTo(sec);
          }}
          onToggleLikeTrack={(t) => void handleToggleLike(t)}
          onToggleShuffle={() => setShuffle((s) => !s)}
          onCycleRepeat={() =>
            setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))
          }
          onToggleMute={() => setMuted((m) => !m)}
          onVolumeChange={(val) => {
            setVolume(val);
            if (val > 0 && muted) setMuted(false);
          }}
          onPlayFromQueue={handlePlayFromQueue}
          onRemoveFromQueue={handleRemoveFromQueue}
          onReorderQueue={handleReorderQueue}
          onInsertToQueue={handleInsertToQueue}
          onCreatePlaylist={handleCreatePlaylistByName}
          onAddToPlaylist={(pid, t) => void handleAddToPlaylist(pid, t)}
        />
      ) : (
        <>
          <div className="flex-1 flex min-h-0 md:p-2 md:gap-2">
            {/* Desktop Sidebar (Spotify / YouTube Music Navigation Shell) */}
            <aside className="hidden md:flex w-60 shrink-0 flex-col md:rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#121212]">
              <div className="h-16 px-5 flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.06]">
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-full bg-rose-600 text-white flex items-center justify-center shrink-0">
                    <Disc3 className="w-4 h-4" />
                  </div>
                  <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
                    LiteM
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void enterSleepMode()}
                    title="Ultra-lite black Sleep Mode"
                    aria-label="Enter Sleep Mode"
                    className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                  >
                    <MoonStar className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setMiniMode(true)}
                    title="Switch to Mini Player (M)"
                    aria-label="Switch to Mini Player"
                    className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                  >
                    <Minimize2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <nav className="p-2.5 space-y-1" aria-label="Primary navigation">
                {(
                  [
                    { id: 'home', label: 'Home', icon: Home },
                    { id: 'search', label: 'Search', icon: Search },
                    { id: 'library', label: 'Library', icon: Library },
                    { id: 'settings', label: 'Settings', icon: Settings },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = activeTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveTab(id)}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold whitespace-nowrap shrink-0 transition-colors ${
                        active
                          ? 'bg-black/[0.06] dark:bg-[#232328] text-neutral-900 dark:text-white'
                          : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-rose-500' : ''}`} />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </nav>

              <div className="mx-4 my-1.5 border-t border-black/[0.06] dark:border-white/[0.06]" />

              <div className="flex-1 min-h-0 flex flex-col px-2.5 pb-2">
                <div className="flex items-center justify-between px-2.5 py-1.5">
                  <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                    Your Library
                  </span>
                  {user && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('library');
                        setLibraryTab('playlists');
                      }}
                      aria-label="Manage playlists"
                      className="p-1 rounded text-neutral-400 hover:text-neutral-900 dark:hover:text-white"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {!user ? (
                  <p className="px-2.5 py-2 text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                    Sign in with Google to save plays, likes, and custom playlists.
                  </p>
                ) : playlists.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-neutral-500 dark:text-neutral-400">
                    No playlists yet.
                  </p>
                ) : (
                  <div className="flex-1 overflow-y-auto space-y-1">
                    {playlists.map((pl) => (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => void handleOpenPlaylist(pl)}
                        className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors ${
                          selectedPlaylist?.id === pl.id && activeTab === 'library'
                            ? 'bg-black/[0.06] dark:bg-[#232328] text-neutral-900 dark:text-white'
                            : 'text-neutral-600 dark:text-neutral-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="w-8 h-8 rounded-md bg-neutral-100 dark:bg-[#232328] flex items-center justify-center shrink-0 text-neutral-500 dark:text-neutral-400">
                          <Music className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-medium truncate text-neutral-900 dark:text-neutral-100">
                            {pl.name}
                          </p>
                          <p className="font-mono-num text-[11px] text-neutral-500 dark:text-neutral-400">
                            {pl.trackCount} tracks
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Quick Performance & Theme Dock */}
              <div className="p-3 border-t border-black/[0.06] dark:border-white/[0.06] flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => updatePref({ theme: theme === 'dark' ? 'light' : 'dark' })}
                  title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-black/[0.08] dark:border-white/[0.08] text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap"
                >
                  {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                  <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => updatePref({ ecoMode: !ecoMode })}
                  title="Toggle Eco Mode"
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                    ecoMode
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-500'
                      : 'border-black/[0.08] dark:border-white/[0.08] text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <span>Eco</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleBoostPerformance()}
                  title="Trim memory & sweep stale cache"
                  aria-label="Boost performance and trim cache"
                  className="p-1.5 rounded-lg border border-black/[0.08] dark:border-white/[0.08] text-neutral-600 dark:text-neutral-300 hover:text-rose-500 hover:border-rose-500/40 transition-colors shrink-0"
                >
                  <Zap className="w-3.5 h-3.5" />
                </button>
              </div>
            </aside>

            {/* Main Column */}
            <div className="flex-1 min-w-0 flex flex-col md:rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#121212] overflow-hidden">
              {/* Top Search, Refresh & Account Bar */}
              <header className="h-16 shrink-0 px-4 md:px-6 flex items-center justify-between gap-3 border-b border-black/[0.06] dark:border-white/[0.06]">
                {/* Mobile Brand */}
                <div className="flex md:hidden items-center gap-2 shrink-0">
                  <div className="w-7 h-7 rounded-full bg-rose-600 text-white flex items-center justify-center">
                    <Disc3 className="w-4 h-4" />
                  </div>
                  <span className="font-display text-base font-bold whitespace-nowrap">LiteM</span>
                </div>

                {/* Search + Refresh Cluster */}
                <div className="flex-1 max-w-2xl flex items-center gap-2">
                  <div className="flex-1 relative">
                    <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      value={searchQuery}
                      onFocus={() => setActiveTab('search')}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        if (activeTab !== 'search') setActiveTab('search');
                      }}
                      placeholder="What do you want to play? (songs, covers, slowed + reverb)"
                      aria-label="Search songs, covers, slowed and reverb"
                      className="w-full h-10 pl-10 pr-8 rounded-full border border-black/10 dark:border-white/10 bg-[#F3F4F6] dark:bg-[#202024] text-sm text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:border-rose-500"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-white"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => void handleRefresh()}
                    title="Refresh feed and recommendations"
                    aria-label="Refresh feed and recommendations"
                    className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-full border border-black/10 dark:border-white/10 bg-[#F3F4F6] dark:bg-[#202024] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-black/[0.06] dark:hover:bg-[#2A2A30] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                    <span className="hidden sm:inline">Refresh</span>
                  </button>
                </div>

                {/* Primary Auth Action + Mobile Mini / Sleep + PWA Install */}
                <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                  <PWAInstallButton compact />
                  <button
                    type="button"
                    onClick={() => setMiniMode(true)}
                    title="Mini Player Mode"
                    aria-label="Open Mini Player"
                    className="md:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  >
                    <Minimize2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void enterSleepMode()}
                    title="Ultra-lite black Sleep Mode"
                    aria-label="Enter Sleep Mode"
                    className="md:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  >
                    <MoonStar className="w-4 h-4" />
                  </button>
                  {!authReady ? (
                    <div className="w-28 h-9 rounded-full bg-black/5 dark:bg-white/5" />
                  ) : user ? (
                    <div className="flex items-center gap-2">
                      {user.photoURL ? (
                        <img
                          src={user.photoURL}
                          alt={user.displayName || 'User'}
                          referrerPolicy="no-referrer"
                          className="w-8 h-8 rounded-full object-cover border border-black/10 dark:border-white/10"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-rose-600 text-white text-xs font-semibold flex items-center justify-center">
                          {(user.displayName || 'U').slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <span className="hidden lg:inline text-sm font-medium max-w-[130px] truncate">
                        {user.displayName || 'Listener'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleSignOut()}
                        title="Sign out"
                        aria-label="Sign out"
                        className="p-2 rounded-full text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                      >
                        <LogOut className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={() => void handleSignIn()}
                      className="px-4 py-2 rounded-full text-xs font-semibold bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 disabled:opacity-60"
                    >
                      {authBusy ? 'Signing in...' : 'Sign in'}
                    </button>
                  )}
                </div>
              </header>

          {authError && (
            <div className="px-6 py-2 bg-rose-500/10 border-b border-rose-500/20 text-xs text-rose-500 flex items-center justify-between">
              <span>{authError}</span>
              <button type="button" onClick={() => setAuthError(null)} aria-label="Dismiss error">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Scrollable Content + Optional Right Drawer */}
          <div className="flex-1 min-h-0 flex">
            <main className="flex-1 overflow-y-auto px-4 md:px-7 py-6 space-y-8">
              {/* HOME TAB */}
              {activeTab === 'home' && (
                <div className="max-w-6xl mx-auto space-y-8">
                  {/* Interactive Mood & Greeting Header */}
                  <section className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-balance">
                        {user
                          ? `${getGreeting()}, ${(user.displayName || 'Listener').split(' ')[0]}`
                          : getGreeting()}
                      </h1>
                    </div>

                    <div className="flex items-center gap-2 overflow-x-auto pb-1">
                      {HOME_MOOD_FILTERS.map((mood) => {
                        const active = homeMood === mood.id;
                        return (
                          <button
                            key={mood.id}
                            type="button"
                            onClick={() => setHomeMood(mood.id)}
                            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                              active
                                ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-900'
                                : 'bg-black/[0.05] dark:bg-[#232328] text-neutral-700 dark:text-neutral-200 hover:bg-black/10 dark:hover:bg-[#2E2E35]'
                            }`}
                          >
                            {mood.label}
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  {/* Personalization Banner when Signed Out */}
                  {authReady && !user && homeMood === 'all' && (
                    <section className="rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-[#F8F9FA] dark:bg-[#18181B] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1 max-w-xl">
                        <h2 className="font-display text-lg font-semibold text-balance">
                          Ad-free music, tuned to what you actually play
                        </h2>
                        <p className="text-sm text-neutral-600 dark:text-neutral-400">
                          Sign in with Google to record your plays, track heavy rotation, and
                          personalize this Home tab automatically.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleSignIn()}
                        className="px-5 py-2.5 rounded-full text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
                      >
                        Sign in with Google
                      </button>
                    </section>
                  )}

                  {/* Selected Mood Filtered Grid */}
                  {homeMood !== 'all' ? (
                    <section className="space-y-4">
                      <div className="flex items-center justify-between gap-4">
                        <h2 className="font-display text-xl font-bold">
                          {HOME_MOOD_FILTERS.find((m) => m.id === homeMood)?.label} picks
                        </h2>
                        {moodTracks.length > 0 && (
                          <button
                            type="button"
                            onClick={() => playTrack(moodTracks[0], moodTracks)}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white transition-colors whitespace-nowrap shrink-0"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            <span>Play all</span>
                          </button>
                        )}
                      </div>

                      {moodLoading ? (
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                          {Array.from({ length: 10 }).map((_, i) => (
                            <div
                              key={i}
                              className="h-56 rounded-xl bg-black/[0.04] dark:bg-[#18181B]"
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                          {moodTracks.slice(0, 15).map((track) => (
                            <TrackCard
                              key={track.videoId}
                              track={track}
                              isCurrent={currentTrack?.videoId === track.videoId}
                              isPlaying={isPlaying}
                              isLiked={statsById.get(track.videoId)?.liked ?? false}
                              onPlay={(t) => playTrack(t, moodTracks)}
                              onToggleLike={(t) => void handleToggleLike(t)}
                              onAddToQueue={handleAddToQueue}
                            />
                          ))}
                        </div>
                      )}
                    </section>
                  ) : (
                    <>
                      {/* Spotify / YT Music Quick Picks Shortcut Grid */}
                      {quickPickTracks.length > 0 && (
                        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                          {quickPickTracks.map((track) => {
                            const active = currentTrack?.videoId === track.videoId;
                            return (
                              <button
                                key={track.videoId}
                                type="button"
                                onClick={() => playTrack(track, quickPickTracks)}
                                className={`group flex items-center gap-3 rounded-lg overflow-hidden text-left transition-colors pr-3 ${
                                  active
                                    ? 'bg-rose-500/15 dark:bg-white/[0.14]'
                                    : 'bg-[#F3F4F6] dark:bg-[#202024] hover:bg-neutral-200/80 dark:hover:bg-[#2A2A30]'
                                }`}
                              >
                                <Artwork
                                  src={track.thumbnail}
                                  alt={track.title}
                                  seed={track.videoId}
                                  className="w-14 h-14 shrink-0"
                                />
                                <div className="min-w-0 flex-1 py-1">
                                  <p
                                    className={`text-sm font-semibold truncate ${
                                      active ? 'text-rose-600 dark:text-rose-400' : ''
                                    }`}
                                  >
                                    {track.title}
                                  </p>
                                  <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                                    {track.artist}
                                  </p>
                                </div>
                                <span
                                  className={`w-9 h-9 rounded-full bg-rose-600 text-white flex items-center justify-center shrink-0 transition-opacity ${
                                    active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                                  }`}
                                >
                                  {active && isPlaying ? (
                                    <Pause className="w-4 h-4 fill-current" />
                                  ) : (
                                    <Play className="w-4 h-4 fill-current ml-0.5" />
                                  )}
                                </span>
                              </button>
                            );
                          })}
                        </section>
                      )}

                      {/* Personalized: Picked from your plays (Album Card Shelf) */}
                      {user && personalizedTracks.length > 0 && (
                        <section className="space-y-3">
                          <div className="flex items-center justify-between gap-4">
                            <div>
                              <h2 className="font-display text-xl font-bold">
                                Made for you
                              </h2>
                              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                                Based on {personalizedBasis.join(' · ')}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => playTrack(personalizedTracks[0], personalizedTracks)}
                              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white transition-colors whitespace-nowrap shrink-0"
                            >
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span>Play all</span>
                            </button>
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                            {personalizedTracks.slice(0, 10).map((track) => (
                              <TrackCard
                                key={track.videoId}
                                track={track}
                                isCurrent={currentTrack?.videoId === track.videoId}
                                isPlaying={isPlaying}
                                isLiked={statsById.get(track.videoId)?.liked ?? false}
                                onPlay={(t) => playTrack(t, personalizedTracks)}
                                onToggleLike={(t) => void handleToggleLike(t)}
                                onAddToQueue={handleAddToQueue}
                              />
                            ))}
                          </div>
                        </section>
                      )}

                      {/* Personalized: Heavy Rotation & Jump Back In */}
                      {user && heavyRotation.length > 0 && (
                        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                          <div className="space-y-3">
                            <div className="flex items-center justify-between gap-3">
                              <h2 className="font-display text-lg font-bold">Heavy rotation</h2>
                              <button
                                type="button"
                                onClick={() => {
                                  const list = heavyRotation.map(statToTrack);
                                  if (list[0]) playTrack(list[0], list);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border border-black/[0.08] dark:border-white/[0.1] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0"
                              >
                                <Play className="w-3 h-3 fill-current" />
                                <span>Play all</span>
                              </button>
                            </div>
                            <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-[#F8F9FA] dark:bg-[#18181B] p-2 space-y-0.5">
                              {heavyRotation.slice(0, 5).map((stat, idx) => {
                                const track = statToTrack(stat);
                                return (
                                  <TrackRow
                                    key={stat.videoId}
                                    track={track}
                                    index={idx}
                                    isCurrent={currentTrack?.videoId === stat.videoId}
                                    isPlaying={isPlaying}
                                    isLiked={stat.liked}
                                    playCount={stat.playCount}
                                    playlists={playlists}
                                    canSaveToLibrary={Boolean(user)}
                                    onPlay={(t) =>
                                      playTrack(
                                        t,
                                        heavyRotation.map(statToTrack)
                                      )
                                    }
                                    onToggleLike={(t) => void handleToggleLike(t)}
                                    onAddToQueue={handleAddToQueue}
                                    onAddToPlaylist={(pid, t) => void handleAddToPlaylist(pid, t)}
                                  />
                                );
                              })}
                            </div>
                          </div>

                          <div className="space-y-3">
                            <div className="flex items-center justify-between gap-3">
                              <h2 className="font-display text-lg font-bold">Jump back in</h2>
                              <button
                                type="button"
                                onClick={() => {
                                  const list = recentlyPlayed.map(statToTrack);
                                  if (list[0]) playTrack(list[0], list);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border border-black/[0.08] dark:border-white/[0.1] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0"
                              >
                                <Play className="w-3 h-3 fill-current" />
                                <span>Play all</span>
                              </button>
                            </div>
                            <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-[#F8F9FA] dark:bg-[#18181B] p-2 space-y-0.5">
                              {recentlyPlayed.slice(0, 5).map((stat) => {
                                const track = statToTrack(stat);
                                return (
                                  <TrackRow
                                    key={stat.videoId}
                                    track={track}
                                    isCurrent={currentTrack?.videoId === stat.videoId}
                                    isPlaying={isPlaying}
                                    isLiked={stat.liked}
                                    playCount={stat.playCount}
                                    playlists={playlists}
                                    canSaveToLibrary={Boolean(user)}
                                    onPlay={(t) =>
                                      playTrack(
                                        t,
                                        recentlyPlayed.map(statToTrack)
                                      )
                                    }
                                    onToggleLike={(t) => void handleToggleLike(t)}
                                    onAddToQueue={handleAddToQueue}
                                    onAddToPlaylist={(pid, t) => void handleAddToPlaylist(pid, t)}
                                  />
                                );
                              })}
                            </div>
                          </div>
                        </section>
                      )}

                      {/* Curated Mood Radio Cards */}
                      <section className="space-y-3">
                        <h2 className="font-display text-xl font-bold">Stations for you</h2>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                          {CURATED_MIXES.map((mix) => (
                            <button
                              key={mix.id}
                              type="button"
                              onClick={() => void handleLaunchMix(mix.query)}
                              className="group text-left rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-[#F8F9FA] dark:bg-[#18181B] hover:bg-neutral-200/70 dark:hover:bg-[#222226] p-3 flex items-center gap-3.5 active:scale-[0.99] transition-all"
                            >
                              <div className="relative w-16 h-16 rounded-lg overflow-hidden shrink-0">
                                <img
                                  src={mix.image}
                                  alt={mix.title}
                                  className="w-full h-full object-cover"
                                />
                                <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                                  <Play className="w-5 h-5 fill-current ml-0.5" />
                                </span>
                              </div>
                              <div className="min-w-0">
                                <p className="font-display text-sm font-semibold truncate">
                                  {mix.title}
                                </p>
                                <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
                                  {mix.subtitle}
                                </p>
                              </div>
                            </button>
                          ))}
                        </div>
                      </section>

                      {/* YouTube Music Live Feed Shelves (Card Grid) */}
                      {homeLoading ? (
                        <section className="space-y-3">
                          <div className="h-6 w-40 rounded bg-black/5 dark:bg-white/5" />
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                            {Array.from({ length: 10 }).map((_, i) => (
                              <div
                                key={i}
                                className="h-56 rounded-xl bg-black/[0.04] dark:bg-[#18181B]"
                              />
                            ))}
                          </div>
                        </section>
                      ) : homeError ? (
                        <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-[#F8F9FA] dark:bg-[#18181B] p-6 flex items-center justify-between gap-4 text-sm text-neutral-500 dark:text-neutral-400">
                          <span>{homeError}</span>
                          <button
                            type="button"
                            onClick={() => void handleRefresh()}
                            className="px-4 py-1.5 rounded-full text-xs font-semibold bg-rose-600 text-white hover:bg-rose-500 shrink-0"
                          >
                            Retry
                          </button>
                        </div>
                      ) : (
                        homeSections.map((sec) => (
                          <section key={sec.title} className="space-y-3">
                            <div className="flex items-center justify-between gap-3">
                              <h2 className="font-display text-xl font-bold">{sec.title}</h2>
                              {sec.tracks.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => playTrack(sec.tracks[0], sec.tracks)}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium border border-black/[0.08] dark:border-white/[0.1] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0"
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                  <span>Play all</span>
                                </button>
                              )}
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                              {sec.tracks.slice(0, 10).map((track) => (
                                <TrackCard
                                  key={track.videoId}
                                  track={track}
                                  isCurrent={currentTrack?.videoId === track.videoId}
                                  isPlaying={isPlaying}
                                  isLiked={statsById.get(track.videoId)?.liked ?? false}
                                  onPlay={(t) => playTrack(t, sec.tracks)}
                                  onToggleLike={(t) => void handleToggleLike(t)}
                                  onAddToQueue={handleAddToQueue}
                                />
                              ))}
                            </div>
                          </section>
                        ))
                      )}
                    </>
                  )}
                </div>
              )}

              {/* SEARCH TAB */}
              {activeTab === 'search' && (
                <div className="max-w-4xl mx-auto space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {QUICK_SEARCH_TOPICS.map((topic) => (
                        <button
                          key={topic}
                          type="button"
                          onClick={() => setSearchQuery(topic)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            searchQuery.toLowerCase() === topic.toLowerCase()
                              ? 'bg-rose-600 text-white'
                              : 'bg-black/[0.05] dark:bg-white/[0.06] text-neutral-700 dark:text-neutral-300 hover:bg-black/10 dark:hover:bg-white/10'
                          }`}
                        >
                          {topic}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1 p-1 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] shrink-0">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'song', label: 'Official Songs' },
                          { id: 'video', label: 'Covers & Videos' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setSearchFilter(tab.id)}
                          className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                            searchFilter === tab.id
                              ? 'bg-white dark:bg-[#232328] text-neutral-900 dark:text-white shadow-sm'
                              : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {!searchQuery.trim() ? (
                    <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-10 text-center space-y-2">
                      <Search className="w-7 h-7 mx-auto text-neutral-400" />
                      <p className="font-display text-base font-semibold">
                        Search YouTube Music
                      </p>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Type any song, artist, or album above. Results are cached locally for
                        instant repeat access.
                      </p>
                    </div>
                  ) : searchLoading ? (
                    <div className="space-y-2">
                      {Array.from({ length: 8 }).map((_, i) => (
                        <div
                          key={i}
                          className="h-14 rounded-lg bg-black/[0.04] dark:bg-white/[0.04]"
                        />
                      ))}
                    </div>
                  ) : searchError ? (
                    <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-4 text-sm text-rose-500">
                      {searchError}
                    </div>
                  ) : searchResults.length === 0 ? (
                    <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-8 text-center text-sm text-neutral-500">
                      No matching tracks found for &ldquo;{searchQuery}&rdquo;.
                    </div>
                  ) : (
                    <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-2 space-y-0.5">
                      {searchResults.map((track, idx) => (
                        <TrackRow
                          key={track.videoId}
                          track={track}
                          index={idx}
                          isCurrent={currentTrack?.videoId === track.videoId}
                          isPlaying={isPlaying}
                          isLiked={statsById.get(track.videoId)?.liked ?? false}
                          playCount={statsById.get(track.videoId)?.playCount}
                          playlists={playlists}
                          canSaveToLibrary={Boolean(user)}
                          onPlay={(t) => playTrack(t, searchResults)}
                          onToggleLike={(t) => void handleToggleLike(t)}
                          onAddToQueue={handleAddToQueue}
                          onAddToPlaylist={(pid, t) => void handleAddToPlaylist(pid, t)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* LIBRARY TAB */}
              {activeTab === 'library' && (
                <div className="max-w-4xl mx-auto space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <h1 className="font-display text-2xl font-semibold">Library</h1>
                    <div className="flex items-center gap-1 p-1 rounded-lg bg-black/[0.05] dark:bg-white/[0.06]">
                      {(
                        [
                          { id: 'liked', label: `Liked (${likedTracks.length})` },
                          { id: 'history', label: `Play History (${recentlyPlayed.length})` },
                          { id: 'playlists', label: `Playlists (${playlists.length})` },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            setLibraryTab(tab.id);
                            if (tab.id !== 'playlists') setSelectedPlaylist(null);
                          }}
                          className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                            libraryTab === tab.id
                              ? 'bg-white dark:bg-[#232328] text-neutral-900 dark:text-white shadow-sm'
                              : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {!user ? (
                    <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-8 text-center space-y-4">
                      <p className="text-sm text-neutral-600 dark:text-neutral-400">
                        Sign in with Google to sync your liked songs, play counts, and playlists.
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleSignIn()}
                        className="px-4 py-2 rounded-lg text-sm font-semibold bg-rose-600 hover:bg-rose-500 text-white transition-colors"
                      >
                        Sign in with Google
                      </button>
                    </div>
                  ) : libraryTab === 'liked' ? (
                    likedTracks.length === 0 ? (
                      <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-8 text-center text-sm text-neutral-500">
                        Tracks you like will appear here.
                      </div>
                    ) : (
                      <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-2 space-y-0.5">
                        {likedTracks.map((track, idx) => (
                          <TrackRow
                            key={track.videoId}
                            track={track}
                            index={idx}
                            isCurrent={currentTrack?.videoId === track.videoId}
                            isPlaying={isPlaying}
                            isLiked={true}
                            playCount={statsById.get(track.videoId)?.playCount}
                            playlists={playlists}
                            canSaveToLibrary={true}
                            onPlay={(t) => playTrack(t, likedTracks)}
                            onToggleLike={(t) => void handleToggleLike(t)}
                            onAddToQueue={handleAddToQueue}
                            onAddToPlaylist={(pid, t) => void handleAddToPlaylist(pid, t)}
                          />
                        ))}
                      </div>
                    )
                  ) : libraryTab === 'history' ? (
                    recentlyPlayed.length === 0 ? (
                      <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-8 text-center text-sm text-neutral-500">
                        Listen to a track for 8+ seconds to record your first play.
                      </div>
                    ) : (
                      <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-2 space-y-0.5">
                        {recentlyPlayed.map((stat, idx) => {
                          const track = statToTrack(stat);
                          return (
                            <TrackRow
                              key={stat.videoId}
                              track={track}
                              index={idx}
                              isCurrent={currentTrack?.videoId === stat.videoId}
                              isPlaying={isPlaying}
                              isLiked={stat.liked}
                              playCount={stat.playCount}
                              playlists={playlists}
                              canSaveToLibrary={true}
                              onPlay={(t) =>
                                playTrack(
                                  t,
                                  recentlyPlayed.map(statToTrack)
                                )
                              }
                              onToggleLike={(t) => void handleToggleLike(t)}
                              onAddToQueue={handleAddToQueue}
                              onAddToPlaylist={(pid, t) => void handleAddToPlaylist(pid, t)}
                            />
                          );
                        })}
                      </div>
                    )
                  ) : selectedPlaylist ? (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => setSelectedPlaylist(null)}
                            className="text-xs font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
                          >
                            ← All playlists
                          </button>
                          <h2 className="font-display text-lg font-semibold">
                            {selectedPlaylist.name}
                          </h2>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeletePlaylist(selectedPlaylist.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-rose-500 hover:bg-rose-500/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>
                      {playlistTracks.length === 0 ? (
                        <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-8 text-center text-sm text-neutral-500">
                          No tracks in this playlist yet. Use the + icon on any track to add one.
                        </div>
                      ) : (
                        <div className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-2 space-y-0.5">
                          {playlistTracks.map((track, idx) => (
                            <TrackRow
                              key={track.videoId}
                              track={track}
                              index={idx}
                              isCurrent={currentTrack?.videoId === track.videoId}
                              isPlaying={isPlaying}
                              isLiked={statsById.get(track.videoId)?.liked ?? false}
                              playlists={playlists}
                              canSaveToLibrary={true}
                              onPlay={(t) => playTrack(t, playlistTracks)}
                              onToggleLike={(t) => void handleToggleLike(t)}
                              onAddToQueue={handleAddToQueue}
                              onAddToPlaylist={(pid, t) => void handleAddToPlaylist(pid, t)}
                              onRemoveFromPlaylist={(vid) => void handleRemoveFromPlaylist(vid)}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <form onSubmit={(e) => void handleCreatePlaylist(e)} className="flex gap-2">
                        <input
                          type="text"
                          value={newPlaylistName}
                          onChange={(e) => setNewPlaylistName(e.target.value)}
                          maxLength={80}
                          placeholder="New playlist name..."
                          className="flex-1 h-10 px-3.5 rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-[#18181B] text-sm focus:outline-none focus:border-rose-500"
                        />
                        <button
                          type="submit"
                          disabled={!newPlaylistName.trim()}
                          className="px-4 py-2 rounded-lg text-sm font-medium bg-rose-600 hover:bg-rose-500 text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          Create playlist
                        </button>
                      </form>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {playlists.map((pl) => (
                          <button
                            key={pl.id}
                            type="button"
                            onClick={() => void handleOpenPlaylist(pl)}
                            className="text-left rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] p-4 flex items-center justify-between gap-3 hover:border-rose-500/40 transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="font-display text-sm font-semibold truncate">
                                {pl.name}
                              </p>
                              <p className="font-mono-num text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                                {pl.trackCount} tracks
                              </p>
                            </div>
                            <ListMusic className="w-4 h-4 text-neutral-400 shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* SETTINGS TAB */}
              {activeTab === 'settings' && (
                <div className="max-w-2xl mx-auto space-y-6">
                  <div className="flex items-center justify-between gap-4">
                    <h1 className="font-display text-2xl font-semibold">Settings</h1>
                    <button
                      type="button"
                      onClick={() => void handleBoostPerformance()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-500 active:scale-[0.98] text-white transition-all whitespace-nowrap shrink-0"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>Boost &amp; Trim Now</span>
                    </button>
                  </div>

                  {boostNotice && (
                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-500 font-medium">
                      {boostNotice}
                    </div>
                  )}

                  <section className="rounded-xl border border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] divide-y divide-black/[0.06] dark:divide-white/[0.06]">
                    {/* Theme */}
                    <div className="p-5 flex items-center justify-between gap-4">
                      <div>
                        <h2 className="text-sm font-semibold">Appearance</h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                          Obsidian dark mode minimizes display power draw during 24/7 listening.
                        </p>
                      </div>
                      <div className="flex items-center gap-1 p-1 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] shrink-0">
                        <button
                          type="button"
                          onClick={() => updatePref({ theme: 'dark' })}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                            theme === 'dark'
                              ? 'bg-white dark:bg-[#232328] text-neutral-900 dark:text-white shadow-sm'
                              : 'text-neutral-500'
                          }`}
                        >
                          <Moon className="w-3.5 h-3.5" />
                          <span>Dark</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => updatePref({ theme: 'light' })}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                            theme === 'light'
                              ? 'bg-white dark:bg-[#232328] text-neutral-900 dark:text-white shadow-sm'
                              : 'text-neutral-500'
                          }`}
                        >
                          <Sun className="w-3.5 h-3.5" />
                          <span>Light</span>
                        </button>
                      </div>
                    </div>

                    {/* Eco Mode */}
                    <div className="p-5 flex items-center justify-between gap-4">
                      <div>
                        <h2 className="text-sm font-semibold">Ultra-Low-Power Eco Mode</h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                          Disables UI animations and compositing filters for low-end PCs and battery
                          longevity.
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={ecoMode}
                        onClick={() => updatePref({ ecoMode: !ecoMode })}
                        className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                          ecoMode ? 'bg-rose-600' : 'bg-neutral-300 dark:bg-neutral-700'
                        }`}
                      >
                        <span
                          className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                            ecoMode ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    {/* Audio Quality */}
                    <div className="p-5 flex items-center justify-between gap-4">
                      <div>
                        <h2 className="text-sm font-semibold">Audio Bandwidth</h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                          Choose Eco for lowest network and CPU decode overhead.
                        </p>
                      </div>
                      <div className="flex items-center gap-1 p-1 rounded-lg bg-black/[0.05] dark:bg-white/[0.06] shrink-0">
                        {(['eco', 'balanced', 'high'] as const).map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => updatePref({ audioQuality: q })}
                            className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize ${
                              audioQuality === q
                                ? 'bg-white dark:bg-[#232328] text-neutral-900 dark:text-white shadow-sm'
                                : 'text-neutral-500'
                            }`}
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Auto Cache Clearer & Cap */}
                    <div className="p-5 space-y-4">
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <h2 className="text-sm font-semibold">Auto Cache Clearer</h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                            Automatically sweeps expired entries every 5 minutes to keep memory
                            lightweight 24/7.
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={autoCleanEnabled}
                          onClick={() => {
                            const next = !autoCleanEnabled;
                            setAutoCleanEnabled(next);
                            setAutoCleanConfig(next, cacheCap);
                          }}
                          className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                            autoCleanEnabled ? 'bg-rose-600' : 'bg-neutral-300 dark:bg-neutral-700'
                          }`}
                        >
                          <span
                            className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                              autoCleanEnabled ? 'translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-black/[0.05] dark:border-white/[0.05]">
                        <div>
                          <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                            Cache Retention Cap
                          </p>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400 font-mono-num mt-0.5">
                            {cacheCount.diskItems} entries on disk · {cacheCount.memoryItems} in
                            memory
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="flex items-center gap-1 p-1 rounded-lg bg-black/[0.05] dark:bg-white/[0.06]">
                            {(
                              [
                                { cap: 25, label: '25 (512MB)' },
                                { cap: 50, label: '50 (Lite)' },
                                { cap: 100, label: '100' },
                                { cap: 160, label: '160' },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.cap}
                                type="button"
                                onClick={() => {
                                  setCacheCap(opt.cap);
                                  setAutoCleanConfig(autoCleanEnabled, opt.cap);
                                }}
                                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                                  cacheCap === opt.cap
                                    ? 'bg-white dark:bg-[#232328] text-neutral-900 dark:text-white shadow-sm'
                                    : 'text-neutral-500'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              await clearAllCache();
                              setCacheCount({ memoryItems: 0, diskItems: 0 });
                              setBoostNotice('Cleared all cached entries.');
                              window.setTimeout(() => setBoostNotice(null), 2400);
                            }}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-black/10 dark:border-white/10 hover:bg-black/5 dark:hover:bg-white/5 whitespace-nowrap shrink-0"
                          >
                            Clear all
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Android APK (512MB RAM / 1GB Storage) */}
                    <div className="p-5 flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <h2 className="text-sm font-semibold">Android APK (512MB RAM / 1GB Go)</h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                          Ultra-lite Kotlin wrapper with native Foreground Media Service for
                          screen-off playback.
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <PWAInstallButton />
                        <button
                          type="button"
                          onClick={() => setAndroidModalOpen(true)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap shrink-0"
                        >
                          <Smartphone className="w-3.5 h-3.5" />
                          <span>Get APK Guide</span>
                        </button>
                      </div>
                    </div>

                    {/* Windows 10 .exe */}
                    <div className="p-5 flex items-center justify-between gap-4">
                      <div>
                        <h2 className="text-sm font-semibold">Windows 10 Desktop App (.exe)</h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                          Build a native WebView2 executable via the included Tauri v2 configuration.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setWinModalOpen(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:opacity-90 whitespace-nowrap shrink-0"
                      >
                        <Monitor className="w-3.5 h-3.5" />
                        <span>Get .exe Guide</span>
                      </button>
                    </div>
                  </section>
                </div>
              )}
            </main>

            {/* Optional Right Slide-Over Drawer (Queue or Lyrics) */}
            {rightDrawer !== 'none' && (
              <aside className="w-80 shrink-0 border-l border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#18181B] flex flex-col">
                <div className="h-12 px-4 flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.06]">
                  <span className="font-display text-sm font-semibold">
                    {rightDrawer === 'queue' ? 'Up Next' : 'Lyrics'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setRightDrawer('none')}
                    aria-label="Close panel"
                    className="p-1.5 rounded text-neutral-400 hover:text-neutral-900 dark:hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {rightDrawer === 'queue' ? (
                  <div className="flex-1 overflow-y-auto p-2 space-y-1">
                    {currentTrack && (
                      <div className="px-2 py-1.5">
                        <p className="text-[11px] font-medium text-neutral-400 mb-1.5">
                          Now playing
                        </p>
                        <div className="flex items-center gap-2.5 p-2 rounded-lg bg-rose-500/10">
                          <Artwork
                            src={currentTrack.thumbnail}
                            alt={currentTrack.title}
                            seed={currentTrack.videoId}
                            className="w-9 h-9 rounded"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-rose-500 truncate">
                              {currentTrack.title}
                            </p>
                            <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                              {currentTrack.artist}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                    <p className="px-2 pt-2 text-[11px] font-medium text-neutral-400">
                      Next in queue
                    </p>
                    {queue.length === 0 ? (
                      <p className="px-2 py-4 text-xs text-neutral-500">
                        Play any track to auto-populate radio tracks.
                      </p>
                    ) : (
                      queue.map((t) => (
                        <button
                          key={t.videoId}
                          type="button"
                          onClick={() => playTrack(t, queue)}
                          className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.04] text-left"
                        >
                          <Artwork
                            src={t.thumbnail}
                            alt={t.title}
                            seed={t.videoId}
                            className="w-9 h-9 rounded"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium truncate">{t.title}</p>
                            <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                              {t.artist}
                            </p>
                          </div>
                          <span className="font-mono-num text-[11px] text-neutral-400 shrink-0">
                            {t.durationText}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="flex-1 overflow-y-auto p-4 text-sm leading-relaxed text-neutral-700 dark:text-neutral-300 whitespace-pre-line">
                    {!currentTrack ? (
                      <p className="text-xs text-neutral-500">Start playing a song to view lyrics.</p>
                    ) : lyricsData.loading ? (
                      <p className="text-xs text-neutral-500">Loading lyrics...</p>
                    ) : lyricsData.lyrics ? (
                      <>
                        {lyricsData.lyrics}
                        {lyricsData.source && (
                          <p className="mt-4 text-xs text-neutral-400">{lyricsData.source}</p>
                        )}
                      </>
                    ) : (
                      <p className="text-xs text-neutral-500">
                        Lyrics are not available for this track.
                      </p>
                    )}
                  </div>
                )}
              </aside>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="flex md:hidden items-center justify-around border-t border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-[#121212] py-1.5"
      >
        {(
          [
            { id: 'home', label: 'Home', icon: Home },
            { id: 'search', label: 'Search', icon: Search },
            { id: 'library', label: 'Library', icon: Library },
            { id: 'settings', label: 'Settings', icon: Settings },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`flex flex-col items-center gap-0.5 px-3 py-1 text-[11px] font-medium ${
              activeTab === id ? 'text-rose-500' : 'text-neutral-500'
            }`}
          >
            <Icon className="w-4 h-4" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {/* Persistent Spotify / YouTube Music Player Bar */}
      <footer className="relative h-[74px] md:h-[78px] shrink-0 border-t border-black/[0.07] dark:border-white/[0.07] bg-white dark:bg-black px-3 md:px-4 flex items-center justify-between gap-2 md:gap-4">
        {/* Mobile playback progress hairline */}
        <div
          aria-hidden="true"
          className="md:hidden absolute top-0 left-0 right-0 h-[2px] bg-black/[0.05] dark:bg-white/[0.06] pointer-events-none"
        >
          <div
            className="h-full bg-rose-600 transition-[width] duration-300"
            style={{ width: `${currentTrack ? progressPct : 0}%` }}
          />
        </div>

        {/* Track Info (tap artwork/title to expand Mini Player) */}
        <div className="flex items-center gap-2 md:gap-3 flex-1 min-w-0 md:flex-none md:w-64 lg:w-72">
          {currentTrack ? (
            <>
              <button
                type="button"
                onClick={() => setMiniMode(true)}
                title="Open Mini Player"
                aria-label={`Open Mini Player for ${currentTrack.title}`}
                className="flex items-center gap-2.5 md:gap-3 flex-1 min-w-0 text-left rounded-lg hover:bg-black/[0.03] dark:hover:bg-white/[0.04] py-1 pr-1 transition-colors"
              >
                <Artwork
                  src={currentTrack.thumbnail}
                  alt={currentTrack.title}
                  seed={currentTrack.videoId}
                  className="w-11 h-11 md:w-[52px] md:h-[52px] rounded-lg border border-black/[0.08] dark:border-white/[0.08] shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold truncate">{currentTrack.title}</p>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                    {playerNotice || currentTrack.artist}
                  </p>
                </div>
              </button>
              <button
                type="button"
                onClick={() => void handleToggleLike(currentTrack)}
                aria-label={currentLiked ? 'Unlike current track' : 'Like current track'}
                className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg shrink-0 transition-colors ${
                  currentLiked ? 'text-rose-500' : 'text-neutral-400 hover:text-rose-500'
                }`}
              >
                <Heart className={`w-4 h-4 ${currentLiked ? 'fill-current' : ''}`} />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setMiniMode(true)}
              title="Open Mini Player"
              aria-label="Open Mini Player"
              className="flex items-center gap-2.5 md:gap-3 min-w-0 text-left rounded-lg hover:bg-black/[0.03] dark:hover:bg-white/[0.04] py-1 pr-2 transition-colors"
            >
              <div className="w-11 h-11 md:w-[52px] md:h-[52px] rounded-lg border border-black/[0.07] dark:border-white/[0.07] bg-neutral-100 dark:bg-[#18181B] flex items-center justify-center text-neutral-400 shrink-0">
                <Disc3 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-neutral-700 dark:text-neutral-200 truncate">
                  {playerNotice || 'Select a track to play'}
                </p>
                <p className="md:hidden text-[11px] text-neutral-400 truncate">Tap for Mini Player</p>
              </div>
            </button>
          )}
        </div>

        {/* Transport & Seek */}
        <div className="shrink-0 md:flex-1 md:max-w-xl flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-1 sm:gap-2.5">
            <button
              type="button"
              onClick={() => setShuffle((s) => !s)}
              aria-label="Toggle shuffle"
              className={`hidden md:inline-flex p-1.5 rounded-md transition-colors ${
                shuffle
                  ? 'text-rose-500 bg-rose-500/10'
                  : 'text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
              }`}
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!currentTrack}
              onClick={() => engineRef.current?.seekTo(Math.max(0, currentTime - 10))}
              title="Rewind 10s"
              aria-label="Rewind 10 seconds"
              className="hidden md:inline-flex p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-white disabled:opacity-40"
            >
              <Rewind className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!currentTrack}
              onClick={playPrev}
              aria-label="Previous track"
              className="min-h-[40px] min-w-[36px] md:min-h-0 md:min-w-0 flex items-center justify-center p-1.5 rounded-md text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white disabled:opacity-40"
            >
              <SkipBack className="w-4 h-4 fill-current" />
            </button>
            <button
              type="button"
              disabled={!currentTrack}
              onClick={() => {
                if (isPlaying) engineRef.current?.pause();
                else engineRef.current?.play();
              }}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-10 h-10 md:w-9 md:h-9 rounded-full bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:scale-[1.05] active:scale-[0.96] flex items-center justify-center transition-transform disabled:opacity-40"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>
            <button
              type="button"
              disabled={!currentTrack}
              onClick={() => advanceTrack(false)}
              aria-label="Next track"
              className="min-h-[40px] min-w-[36px] md:min-h-0 md:min-w-0 flex items-center justify-center p-1.5 rounded-md text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white disabled:opacity-40"
            >
              <SkipForward className="w-4 h-4 fill-current" />
            </button>
            <button
              type="button"
              onClick={() => setMiniMode(true)}
              title="Open Mini Player"
              aria-label="Open Mini Player"
              className="md:hidden min-h-[40px] min-w-[36px] flex items-center justify-center p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
            >
              <Minimize2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!currentTrack}
              onClick={() => engineRef.current?.seekTo(currentTime + 10)}
              title="Fast forward 10s"
              aria-label="Fast forward 10 seconds"
              className="hidden md:inline-flex p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-white disabled:opacity-40"
            >
              <FastForward className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))
              }
              aria-label={`Repeat mode: ${repeat}`}
              className={`hidden md:inline-flex p-1.5 rounded-md transition-colors ${
                repeat !== 'off'
                  ? 'text-rose-500 bg-rose-500/10'
                  : 'text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
              }`}
            >
              {repeat === 'one' ? (
                <Repeat1 className="w-3.5 h-3.5" />
              ) : (
                <Repeat className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div className="hidden md:flex w-full items-center gap-2.5">
            <span className="font-mono-num text-[11px] text-neutral-500 w-9 text-right">
              {formatTime(currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={safeDuration}
              value={Math.min(currentTime, safeDuration)}
              disabled={!currentTrack}
              onChange={(e) => {
                const next = Number(e.target.value);
                setCurrentTime(next);
                engineRef.current?.seekTo(next);
              }}
              aria-label="Seek track progress"
              style={{
                background: `linear-gradient(to right, #e11d48 ${progressPct}%, rgba(148,163,184,0.22) ${progressPct}%)`,
              }}
              className="litem-slider flex-1 cursor-pointer disabled:opacity-40"
            />
            <span className="font-mono-num text-[11px] text-neutral-500 w-9">
              {formatTime(duration)}
            </span>
          </div>
        </div>

        {/* Queue, Lyrics, Mini Mode & Volume */}
        <div className="hidden md:flex items-center justify-end gap-1.5 w-60 lg:w-72">
          <button
            type="button"
            onClick={() => setRightDrawer((d) => (d === 'lyrics' ? 'none' : 'lyrics'))}
            title="Lyrics"
            aria-label="Toggle lyrics"
            className={`p-2 rounded-md transition-colors ${
              rightDrawer === 'lyrics'
                ? 'bg-rose-500/10 text-rose-500'
                : 'text-neutral-500 hover:text-neutral-900 dark:hover:text-white'
            }`}
          >
            <Mic2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setRightDrawer((d) => (d === 'queue' ? 'none' : 'queue'))}
            title="Up Next Queue"
            aria-label="Toggle queue"
            className={`p-2 rounded-md transition-colors ${
              rightDrawer === 'queue'
                ? 'bg-rose-500/10 text-rose-500'
                : 'text-neutral-500 hover:text-neutral-900 dark:hover:text-white'
            }`}
          >
            <ListMusic className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void enterSleepMode()}
            title="Ultra-lite black Sleep Mode"
            aria-label="Enter Sleep Mode"
            className="p-2 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
          >
            <MoonStar className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setMiniMode(true)}
            title="Mini Player Mode (M)"
            aria-label="Mini Player Mode"
            className="p-2 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
          >
            <Minimize2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? 'Unmute' : 'Mute'}
            className="p-2 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
          >
            {muted || volume === 0 ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={100}
            value={effectiveVolume}
            onChange={(e) => {
              const val = Number(e.target.value);
              setVolume(val);
              if (val > 0 && muted) setMuted(false);
            }}
            aria-label="Volume"
            style={{
              background: `linear-gradient(to right, #e11d48 ${effectiveVolume}%, rgba(148,163,184,0.22) ${effectiveVolume}%)`,
            }}
            className="litem-slider w-20 cursor-pointer"
          />
        </div>
      </footer>
        </>
      )}

      {!sleepMode && (
        <>
          <OfflineIndicator />
          <WindowsDesktopModal open={winModalOpen} onClose={() => setWinModalOpen(false)} />
          <AndroidApkModal
            open={androidModalOpen}
            onClose={() => setAndroidModalOpen(false)}
          />
          <DesktopAuthModal
            isOpen={desktopAuthModalOpen}
            onClose={() => setDesktopAuthModalOpen(false)}
          />
        </>
      )}
    </div>
  );
}
