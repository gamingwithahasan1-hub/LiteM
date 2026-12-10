import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import {
  apiUrl,
  getAndroidBridge,
  getApiBaseUrl,
  getSavedServerUrl,
  isTauri,
  safeFetchJson,
} from '../lib/api';
import { getInstantSongColorHex, resolveCoverPalette, rgbToHex } from '../lib/coverColor';
import type { AudioQuality, MusicTrack } from '../types/music';

export type FrequencyReadResult = 'live' | 'embed' | 'paused';

export interface AudioEngineHandle {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  setVolume: (vol: number) => void;
  getFrequencyData: (target: Uint8Array<ArrayBuffer>) => FrequencyReadResult;
  getFrequencyBinCount: () => number;
}

interface AudioEngineProps {
  track: MusicTrack | null;
  queue?: MusicTrack[];
  quality: AudioQuality;
  volume: number;
  isPlaying: boolean;
  onTimeUpdate: (currentSec: number, durationSec: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onEnded: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSyncNativeTrack?: (videoId: string, playing: boolean, currentSec: number, durationSec: number) => void;
  onStatusMessage: (msg: string | null) => void;
}

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setVolume: (vol: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  loadVideoById: (opts: {
    videoId: string;
    startSeconds?: number;
    suggestedQuality?: string;
  }) => void;
  destroy: () => void;
}

export interface NativeAuthResult {
  idToken?: string;
  accessToken?: string;
  displayName?: string;
}

interface NativeCallbacks {
  onTimeUpdate: (curSec: number, durSec: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onEnded: () => void;
  onNext: () => void;
  onPrev: () => void;
  onError: () => void;
  onFallbackEmbed?: (videoId: string) => void;
  onNativeTrackChanged?: (videoId: string, playing: boolean, durationSec: number) => void;
  onSyncSnapshot?: (videoId: string, playing: boolean, currentSec: number, durationSec: number) => void;
  onExternalPlayPause?: (playing: boolean) => void;
  onExternalSeek?: (seconds: number) => void;
  onExternalStop?: () => void;
  onAuthResult?: (payload: NativeAuthResult) => void;
}

declare global {
  interface Window {
    __litemNativeBridge?: NativeCallbacks;
    __litemPendingNativeAuth?: NativeAuthResult | null;
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          height: string | number;
          width: string | number;
          videoId?: string;
          host?: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (e: { target: YTPlayerInstance }) => void;
            onStateChange?: (e: { data: number; target: YTPlayerInstance }) => void;
            onError?: (e: { data?: number; target?: YTPlayerInstance }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
        CUED?: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;

function ensureYouTubeIframeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve) => {
      const prevCallback = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prevCallback?.();
        resolve();
      };
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    });
  }
  return ytApiPromise;
}

export const AudioEngine = forwardRef<AudioEngineHandle, AudioEngineProps>(
  function AudioEngine(
    {
      track,
      queue = [],
      quality,
      volume,
      isPlaying,
      onTimeUpdate,
      onPlayStateChange,
      onEnded,
      onNext,
      onPrev,
      onSyncNativeTrack,
      onStatusMessage,
    },
    ref
  ) {
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const ytHostRef = useRef<HTMLDivElement | null>(null);
    const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
    const modeRef = useRef<'audio' | 'embed' | 'native'>('audio');
    const latestTrackIdRef = useRef<string | null>(null);
    const latestTrackRef = useRef<MusicTrack | null>(track);
    const embedProgressRef = useRef<{ videoId: string; lastTime: number; retries: number }>({
      videoId: '',
      lastTime: 0,
      retries: 0,
    });
    const volumeRef = useRef(volume);
    const isPlayingRef = useRef(isPlaying);
    const qualityRef = useRef(quality);
    const lastPositionReportTsRef = useRef(0);
    const lastExternalSyncTsRef = useRef(0);
    const userPausedRef = useRef(false);
    const autoResumeCountRef = useRef(0);
    const trackColorHexRef = useRef<string>('#6366f1');
    const alreadyPlayingNativeIdRef = useRef<string | null>(null);
    const startEmbedFallbackRef = useRef<((targetTrack: MusicTrack) => Promise<void>) | null>(null);

    const audioCtxRef = useRef<AudioContext | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const mediaSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
    const connectedAudioElRef = useRef<HTMLAudioElement | null>(null);

    const callbacksRef = useRef({
      onTimeUpdate,
      onPlayStateChange,
      onEnded,
      onNext,
      onPrev,
      onSyncNativeTrack,
      onStatusMessage,
    });

    callbacksRef.current = {
      onTimeUpdate,
      onPlayStateChange,
      onEnded,
      onNext,
      onPrev,
      onSyncNativeTrack,
      onStatusMessage,
    };
    latestTrackRef.current = track;
    volumeRef.current = volume;
    isPlayingRef.current = isPlaying;
    qualityRef.current = quality;

    const destroyYtPlayer = () => {
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore
        }
        ytPlayerRef.current = null;
      }
      if (ytHostRef.current) {
        ytHostRef.current.innerHTML = '';
      }
    };

    const syncAndroidExternal = (
      playing: boolean,
      posSec = 0,
      durSec = 0,
      force = false
    ) => {
      const bridge = getAndroidBridge();
      const active = latestTrackRef.current;
      if (!bridge?.syncExternalState || !active || modeRef.current === 'native') return;
      const now = Date.now();
      if (!force && now - lastExternalSyncTsRef.current < 4500) return;
      lastExternalSyncTsRef.current = now;
      bridge.syncExternalState(
        active.title,
        active.artist,
        active.album || 'LiteM',
        playing,
        Math.max(0, posSec),
        Math.max(0, durSec || active.durationSec || 0),
        active.thumbnail || '',
        trackColorHexRef.current || '#6366f1'
      );
    };

    const resumeAudioContextIfNeeded = () => {
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
    };

    const ensureAnalyserNode = (): AnalyserNode | null => {
      const el = audioRef.current;
      if (!el || typeof window === 'undefined' || modeRef.current === 'native') return null;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;

      try {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioCtx({ latencyHint: 'playback' });
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }

        if (!analyserRef.current) {
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          analyser.smoothingTimeConstant = 0.72;
          analyser.minDecibels = -82;
          analyser.maxDecibels = -16;
          analyserRef.current = analyser;
        }

        if (connectedAudioElRef.current !== el) {
          const source = ctx.createMediaElementSource(el);
          source.connect(analyserRef.current);
          analyserRef.current.connect(ctx.destination);
          mediaSourceRef.current = source;
          connectedAudioElRef.current = el;
        }

        return analyserRef.current;
      } catch {
        return null;
      }
    };

    useImperativeHandle(ref, () => ({
      play: () => {
        userPausedRef.current = false;
        autoResumeCountRef.current = 0;
        if (modeRef.current === 'native') {
          getAndroidBridge()?.resume?.();
        } else if (modeRef.current === 'audio') {
          resumeAudioContextIfNeeded();
          audioRef.current?.play().catch(() => {});
          syncAndroidExternal(
            true,
            audioRef.current?.currentTime || 0,
            audioRef.current?.duration || 0,
            true
          );
        } else {
          ytPlayerRef.current?.playVideo();
          syncAndroidExternal(
            true,
            ytPlayerRef.current?.getCurrentTime?.() || 0,
            ytPlayerRef.current?.getDuration?.() || 0,
            true
          );
        }
      },
      pause: () => {
        userPausedRef.current = true;
        if (modeRef.current === 'native') {
          getAndroidBridge()?.pause?.();
        } else if (modeRef.current === 'audio') {
          audioRef.current?.pause();
          syncAndroidExternal(
            false,
            audioRef.current?.currentTime || 0,
            audioRef.current?.duration || 0,
            true
          );
        } else {
          ytPlayerRef.current?.pauseVideo();
          syncAndroidExternal(
            false,
            ytPlayerRef.current?.getCurrentTime?.() || 0,
            ytPlayerRef.current?.getDuration?.() || 0,
            true
          );
        }
      },
      seekTo: (seconds: number) => {
        const clamped = Math.max(0, seconds);
        if (modeRef.current === 'native') {
          getAndroidBridge()?.seekTo?.(clamped);
        } else if (modeRef.current === 'audio' && audioRef.current) {
          audioRef.current.currentTime = clamped;
          syncAndroidExternal(isPlayingRef.current, clamped, audioRef.current.duration || 0, true);
        } else if (ytPlayerRef.current && typeof ytPlayerRef.current.seekTo === 'function') {
          ytPlayerRef.current.seekTo(clamped, true);
          syncAndroidExternal(
            isPlayingRef.current,
            clamped,
            ytPlayerRef.current.getDuration?.() || 0,
            true
          );
        }
      },
      setVolume: (vol: number) => {
        const clamped = Math.max(0, Math.min(100, vol));
        if (modeRef.current === 'native') {
          getAndroidBridge()?.setVolume?.(clamped);
        }
        if (audioRef.current) {
          audioRef.current.volume = clamped / 100;
        }
        ytPlayerRef.current?.setVolume(clamped);
      },
      getFrequencyBinCount: () => analyserRef.current?.frequencyBinCount ?? 256,
      getFrequencyData: (target: Uint8Array<ArrayBuffer>) => {
        if (!isPlayingRef.current) {
          target.fill(0);
          return 'paused';
        }
        if (modeRef.current === 'embed' || modeRef.current === 'native') {
          return 'embed';
        }
        const analyser = ensureAnalyserNode();
        if (!analyser) {
          return 'embed';
        }
        if (target.length === analyser.frequencyBinCount) {
          analyser.getByteFrequencyData(target);
        } else {
          const tmp = new Uint8Array(analyser.frequencyBinCount);
          analyser.getByteFrequencyData(tmp);
          const len = Math.min(target.length, tmp.length);
          for (let i = 0; i < len; i++) target[i] = tmp[i];
        }
        return 'live';
      },
    }));

    // Register callback bridge for Android Foreground Media Service
    useEffect(() => {
      window.__litemNativeBridge = {
        onTimeUpdate: (curSec: number, durSec: number) => {
          if (!document.hidden) {
            callbacksRef.current.onTimeUpdate(curSec, durSec);
          }
        },
        onPlayStateChange: (playing: boolean) => {
          callbacksRef.current.onPlayStateChange(playing);
        },
        onEnded: () => {
          callbacksRef.current.onEnded();
        },
        onNext: () => {
          callbacksRef.current.onNext();
        },
        onPrev: () => {
          callbacksRef.current.onPrev();
        },
        onError: () => {
          callbacksRef.current.onStatusMessage('Playback error — skipping to next.');
          callbacksRef.current.onEnded();
        },
        onFallbackEmbed: (videoId: string) => {
          const active = latestTrackRef.current;
          if (!active || active.videoId !== videoId) return;
          void startEmbedFallbackRef.current?.(active);
        },
        onNativeTrackChanged: (videoId: string, playing: boolean, durationSec: number) => {
          if (!videoId) return;
          if (latestTrackRef.current?.videoId !== videoId) {
            alreadyPlayingNativeIdRef.current = videoId;
            latestTrackIdRef.current = videoId;
          }
          callbacksRef.current.onSyncNativeTrack?.(videoId, playing, 0, durationSec);
        },
        onSyncSnapshot: (
          videoId: string,
          playing: boolean,
          currentSec: number,
          durationSec: number
        ) => {
          if (!videoId) return;
          if (latestTrackRef.current?.videoId !== videoId) {
            alreadyPlayingNativeIdRef.current = videoId;
            latestTrackIdRef.current = videoId;
          }
          callbacksRef.current.onSyncNativeTrack?.(videoId, playing, currentSec, durationSec);
        },
        onExternalPlayPause: (playing: boolean) => {
          if (playing) {
            userPausedRef.current = false;
            autoResumeCountRef.current = 0;
            if (modeRef.current === 'audio') {
              resumeAudioContextIfNeeded();
              audioRef.current?.play().catch(() => {});
            } else if (modeRef.current === 'embed') {
              ytPlayerRef.current?.playVideo();
            }
          } else {
            userPausedRef.current = true;
            if (modeRef.current === 'audio') {
              audioRef.current?.pause();
            } else if (modeRef.current === 'embed') {
              ytPlayerRef.current?.pauseVideo();
            }
          }
          callbacksRef.current.onPlayStateChange(playing);
        },
        onExternalSeek: (seconds: number) => {
          const clamped = Math.max(0, seconds);
          if (modeRef.current === 'audio' && audioRef.current) {
            audioRef.current.currentTime = clamped;
          } else if (
            modeRef.current === 'embed' &&
            ytPlayerRef.current &&
            typeof ytPlayerRef.current.seekTo === 'function'
          ) {
            ytPlayerRef.current.seekTo(clamped, true);
          }
        },
        onExternalStop: () => {
          userPausedRef.current = true;
          audioRef.current?.pause();
          ytPlayerRef.current?.pauseVideo();
          callbacksRef.current.onPlayStateChange(false);
        },
        onAuthResult: (payload: NativeAuthResult) => {
          if (payload && (payload.idToken || payload.accessToken)) {
            window.__litemPendingNativeAuth = payload;
            window.dispatchEvent(new CustomEvent('litem-native-auth', { detail: payload }));
          }
        },
      };
      return () => {
        delete window.__litemNativeBridge;
      };
    }, []);

    // Immediately sync time once when screen turns back on / tab becomes visible
    useEffect(() => {
      const onVisibility = () => {
        if (document.hidden) return;
        if (modeRef.current === 'audio' && audioRef.current) {
          const el = audioRef.current;
          callbacksRef.current.onTimeUpdate(el.currentTime || 0, el.duration || 0);
        } else if (modeRef.current === 'embed' && ytPlayerRef.current) {
          try {
            const cur = ytPlayerRef.current.getCurrentTime?.() || 0;
            const dur =
              ytPlayerRef.current.getDuration?.() || latestTrackRef.current?.durationSec || 0;
            callbacksRef.current.onTimeUpdate(cur, dur);
          } catch {
            // Ignore transient reads
          }
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      return () => document.removeEventListener('visibilitychange', onVisibility);
    }, []);

    // MediaSession API for Android lock screen, Bluetooth & Windows hardware keys
    useEffect(() => {
      if (!('mediaSession' in navigator) || !track) return;
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album || 'LiteM',
          artwork: track.thumbnail
            ? [{ src: track.thumbnail, sizes: '320x320', type: 'image/jpeg' }]
            : [],
        });
        navigator.mediaSession.setActionHandler('play', () => {
          if (modeRef.current === 'native') {
            getAndroidBridge()?.resume?.();
          } else if (modeRef.current === 'audio') {
            resumeAudioContextIfNeeded();
            audioRef.current?.play().catch(() => {});
          } else {
            ytPlayerRef.current?.playVideo();
          }
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          if (modeRef.current === 'native') getAndroidBridge()?.pause?.();
          else if (modeRef.current === 'audio') audioRef.current?.pause();
          else ytPlayerRef.current?.pauseVideo();
        });
        navigator.mediaSession.setActionHandler('previoustrack', () =>
          callbacksRef.current.onPrev()
        );
        navigator.mediaSession.setActionHandler('nexttrack', () =>
          callbacksRef.current.onNext()
        );
        navigator.mediaSession.setActionHandler('seekto', (details) => {
          if (typeof details.seekTime !== 'number') return;
          const t = Math.max(0, details.seekTime);
          if (modeRef.current === 'native') getAndroidBridge()?.seekTo?.(t);
          else if (modeRef.current === 'audio' && audioRef.current) audioRef.current.currentTime = t;
          else ytPlayerRef.current?.seekTo(t, true);
        });
      } catch {
        // Ignore unsupported browser environments
      }
    }, [track]);

    useEffect(() => {
      if ('mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
        } catch {
          // Ignore
        }
      }
    }, [isPlaying]);

    // Sync volume changes cleanly
    useEffect(() => {
      if (modeRef.current === 'native') {
        getAndroidBridge()?.setVolume?.(volume);
      }
      if (audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, volume / 100));
      ytPlayerRef.current?.setVolume(volume);
    }, [volume]);

    // Lightweight 1Hz timer while actively playing in embed mode
    useEffect(() => {
      if (!isPlaying) return;
      const timer = window.setInterval(() => {
        if (modeRef.current === 'embed' && ytPlayerRef.current) {
          try {
            const cur = ytPlayerRef.current.getCurrentTime() || 0;
            const dur = ytPlayerRef.current.getDuration() || latestTrackRef.current?.durationSec || 0;
            if (latestTrackRef.current && embedProgressRef.current.videoId === latestTrackRef.current.videoId) {
              embedProgressRef.current.lastTime = Math.max(embedProgressRef.current.lastTime, cur);
            }
            if (!document.hidden) {
              callbacksRef.current.onTimeUpdate(cur, dur);
            }
            syncAndroidExternal(true, cur, dur, false);
          } catch {
            // Ignore transient player reads
          }
        }
      }, 1000);
      return () => window.clearInterval(timer);
    }, [isPlaying, track?.durationSec]);

    // Keep Android :audio service queue synced so background skip/auto-next runs with zero WebView wakeups
    useEffect(() => {
      const bridge = getAndroidBridge();
      if (!bridge?.setNativeQueue) return;
      const combined: MusicTrack[] = [];
      const seen = new Set<string>();
      const push = (t: MusicTrack | null | undefined) => {
        if (!t?.videoId || seen.has(t.videoId)) return;
        seen.add(t.videoId);
        combined.push(t);
      };
      push(track);
      for (const item of queue) {
        push(item);
        if (combined.length >= 25) break;
      }
      try {
        const payload = combined.map((t) => ({
          videoId: t.videoId,
          title: t.title,
          artist: t.artist,
          album: t.album || 'LiteM',
          thumbnail: t.thumbnail || '',
          accentColorHex: getInstantSongColorHex(t.thumbnail, t.videoId),
          durationSec: t.durationSec || 0,
        }));
        bridge.setNativeQueue(JSON.stringify(payload));
      } catch {
        // Ignore serialization failure
      }
    }, [track, queue]);

    // Load new track cleanly
    useEffect(() => {
      if (!track) {
        latestTrackIdRef.current = null;
        alreadyPlayingNativeIdRef.current = null;
        getAndroidBridge()?.stop?.();
        audioRef.current?.pause();
        destroyYtPlayer();
        return;
      }

      if (alreadyPlayingNativeIdRef.current === track.videoId) {
        alreadyPlayingNativeIdRef.current = null;
        modeRef.current = 'native';
        latestTrackIdRef.current = track.videoId;
        trackColorHexRef.current = getInstantSongColorHex(track.thumbnail, track.videoId);
        return;
      }

      let cancelled = false;
      latestTrackIdRef.current = track.videoId;
      trackColorHexRef.current = getInstantSongColorHex(track.thumbnail, track.videoId);
      callbacksRef.current.onStatusMessage(null);

      void resolveCoverPalette(track.thumbnail, track.videoId).then((palette) => {
        if (cancelled || latestTrackIdRef.current !== track.videoId) return;
        const resolvedHex = rgbToHex(palette.primary);
        if (resolvedHex !== trackColorHexRef.current) {
          trackColorHexRef.current = resolvedHex;
          if (modeRef.current === 'native') {
            getAndroidBridge()?.updateNativeAppearance?.(resolvedHex);
          } else if (modeRef.current === 'embed') {
            const cur = ytPlayerRef.current?.getCurrentTime?.() || 0;
            const dur = ytPlayerRef.current?.getDuration?.() || track.durationSec || 0;
            syncAndroidExternal(isPlayingRef.current, cur, dur, true);
          } else if (modeRef.current === 'audio' && audioRef.current) {
            syncAndroidExternal(
              !audioRef.current.paused,
              audioRef.current.currentTime || 0,
              audioRef.current.duration || track.durationSec || 0,
              true
            );
          }
        }
      });

      const startEmbedFallback = async (targetTrack: MusicTrack) => {
        if (cancelled || latestTrackIdRef.current !== targetTrack.videoId) return;
        modeRef.current = 'embed';
        userPausedRef.current = false;
        autoResumeCountRef.current = 0;
        embedProgressRef.current = {
          videoId: targetTrack.videoId,
          lastTime: 0,
          retries: 0,
        };
        if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current.removeAttribute('src');
        }
        syncAndroidExternal(true, 0, targetTrack.durationSec || 0, true);

        await ensureYouTubeIframeApi();
        if (cancelled || latestTrackIdRef.current !== targetTrack.videoId || !ytHostRef.current) return;

        const suggestedQuality = qualityRef.current === 'eco' ? 'small' : 'medium';

        if (ytPlayerRef.current) {
          ytPlayerRef.current.setVolume(volumeRef.current);
          ytPlayerRef.current.loadVideoById({
            videoId: targetTrack.videoId,
            startSeconds: 0,
            suggestedQuality,
          });
          return;
        }

        ytHostRef.current.innerHTML = '';
        const mountNode = document.createElement('div');
        ytHostRef.current.appendChild(mountNode);

        const safeOrigin =
          typeof window !== 'undefined' &&
          (window.location.protocol === 'http:' || window.location.protocol === 'https:')
            ? window.location.origin
            : undefined;

        ytPlayerRef.current = new window.YT!.Player(mountNode, {
          height: '200',
          width: '200',
          videoId: targetTrack.videoId,
          host: 'https://www.youtube.com',
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            enablejsapi: 1,
            fs: 0,
            iv_load_policy: 3,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            ...(safeOrigin ? { origin: safeOrigin } : {}),
          },
          events: {
            onReady: (event) => {
              event.target.setVolume(volumeRef.current);
              const latest = latestTrackRef.current;
              if (latest && latest.videoId !== targetTrack.videoId) {
                event.target.loadVideoById({
                  videoId: latest.videoId,
                  startSeconds: 0,
                  suggestedQuality,
                });
                return;
              }
              if (!userPausedRef.current) {
                event.target.playVideo();
              }
            },
            onStateChange: (event) => {
              const states = window.YT?.PlayerState;
              if (!states) return;
              const activeTrack = latestTrackRef.current;
              const prog = embedProgressRef.current;
              const cuedState = states.CUED ?? 5;

              if (event.data === cuedState) {
                if (!userPausedRef.current && isPlayingRef.current) {
                  try {
                    event.target.playVideo();
                  } catch {
                    // Ignore
                  }
                }
                return;
              }

              if (event.data === states.PLAYING) {
                autoResumeCountRef.current = 0;
                callbacksRef.current.onPlayStateChange(true);
                const cur = event.target.getCurrentTime() || 0;
                const dur = event.target.getDuration() || activeTrack?.durationSec || 0;
                if (activeTrack && prog.videoId === activeTrack.videoId) {
                  prog.lastTime = Math.max(prog.lastTime, cur);
                }
                callbacksRef.current.onTimeUpdate(cur, dur);
                syncAndroidExternal(true, cur, dur, true);
              } else if (event.data === states.PAUSED) {
                const cur = event.target.getCurrentTime() || 0;
                const dur = event.target.getDuration() || activeTrack?.durationSec || 0;

                if (
                  getAndroidBridge() &&
                  !userPausedRef.current &&
                  isPlayingRef.current &&
                  autoResumeCountRef.current < 2
                ) {
                  autoResumeCountRef.current += 1;
                  window.setTimeout(() => {
                    if (
                      !userPausedRef.current &&
                      isPlayingRef.current &&
                      modeRef.current === 'embed'
                    ) {
                      try {
                        event.target.playVideo();
                      } catch {
                        // Ignore
                      }
                    }
                  }, 250);
                  return;
                }

                callbacksRef.current.onPlayStateChange(false);
                syncAndroidExternal(false, cur, dur, true);
              } else if (event.data === states.ENDED) {
                const cur = event.target.getCurrentTime() || prog.lastTime || 0;
                const expectedDur = event.target.getDuration() || activeTrack?.durationSec || 0;

                if (
                  activeTrack &&
                  prog.videoId === activeTrack.videoId &&
                  expectedDur >= 90 &&
                  cur >= 20 &&
                  cur < expectedDur - 15 &&
                  prog.retries < 1
                ) {
                  prog.retries += 1;
                  event.target.loadVideoById({
                    videoId: activeTrack.videoId,
                    startSeconds: Math.floor(cur),
                    suggestedQuality: qualityRef.current === 'eco' ? 'small' : 'medium',
                  });
                  return;
                }

                callbacksRef.current.onPlayStateChange(false);
                callbacksRef.current.onEnded();
              }
            },
            onError: (event) => {
              const errCode = Number(event?.data || 0);
              const activeTrack = latestTrackRef.current;
              const prog = embedProgressRef.current;
              const isPermanentEmbedBlock = errCode === 100 || errCode === 101 || errCode === 150;

              if (
                !isPermanentEmbedBlock &&
                activeTrack &&
                prog.videoId === activeTrack.videoId &&
                prog.lastTime >= 10 &&
                prog.retries < 1 &&
                event?.target
              ) {
                prog.retries += 1;
                event.target.loadVideoById({
                  videoId: activeTrack.videoId,
                  startSeconds: Math.floor(prog.lastTime),
                  suggestedQuality: qualityRef.current === 'eco' ? 'small' : 'medium',
                });
                return;
              }

              callbacksRef.current.onStatusMessage(
                'Track unavailable for embed — skipping to next.'
              );
              callbacksRef.current.onEnded();
            },
          },
        });
      };

      startEmbedFallbackRef.current = startEmbedFallback;

      async function loadStream() {
        if (!track) return;

        // 1) On Android APK, resolve & play direct audio-only AAC inside isolated :audio service first (saves ~250MB WebView RAM)
        const androidBridge = getAndroidBridge();
        if (androidBridge?.isNativeAudioSupported?.() && androidBridge.playNativeTrack) {
          modeRef.current = 'native';
          userPausedRef.current = false;
          destroyYtPlayer();
          if (audioRef.current) {
            audioRef.current.pause();
            audioRef.current.removeAttribute('src');
          }
          androidBridge.setVolume?.(volumeRef.current);
          androidBridge.playNativeTrack(
            track.videoId,
            quality === 'eco' ? 'eco' : 'best',
            getApiBaseUrl(),
            track.title,
            track.artist,
            track.album || 'LiteM',
            track.thumbnail || '',
            trackColorHexRef.current || '#6366f1',
            track.durationSec || 0
          );
          return;
        }

        let streamInfo: { mode: 'audio' | 'embed'; audioUrl?: string } = { mode: 'embed' };
        const shouldProbeServer =
          !isTauri() || Boolean(getSavedServerUrl()) || Boolean(import.meta.env.VITE_API_BASE_URL?.trim());
        if (shouldProbeServer) {
          const { ok, data } = await safeFetchJson<{ mode: 'audio' | 'embed'; audioUrl?: string }>(
            apiUrl(
              `/api/music/stream/${encodeURIComponent(track.videoId)}?quality=${quality === 'eco' ? 'eco' : 'best'}`
            ),
            { timeoutMs: 2500 }
          );
          if (ok && data && (data.mode === 'audio' || data.mode === 'embed')) {
            streamInfo = data;
          }
        }

        if (cancelled || latestTrackIdRef.current !== track.videoId) return;

        if (
          streamInfo.mode === 'audio' &&
          streamInfo.audioUrl &&
          androidBridge?.isNativeAudioSupported?.() &&
          androidBridge.playTrack
        ) {
          modeRef.current = 'native';
          destroyYtPlayer();
          if (audioRef.current) {
            audioRef.current.pause();
            audioRef.current.removeAttribute('src');
          }
          const absoluteStreamUrl = apiUrl(streamInfo.audioUrl);
          androidBridge.setVolume?.(volumeRef.current);
          androidBridge.playTrack(
            absoluteStreamUrl,
            track.title,
            track.artist,
            track.album || 'LiteM',
            track.thumbnail || '',
            trackColorHexRef.current || '#6366f1'
          );
          return;
        }

        if (streamInfo.mode === 'audio' && streamInfo.audioUrl && audioRef.current) {
          modeRef.current = 'audio';
          destroyYtPlayer();
          const el = audioRef.current;
          el.src = apiUrl(streamInfo.audioUrl);
          el.volume = volumeRef.current / 100;
          try {
            resumeAudioContextIfNeeded();
            await el.play();
            callbacksRef.current.onPlayStateChange(true);
          } catch {
            callbacksRef.current.onPlayStateChange(false);
          }
          return;
        }

        await startEmbedFallback(track);
      }

      void loadStream();

      return () => {
        cancelled = true;
      };
    }, [track?.videoId, quality]);

    useEffect(() => {
      return () => {
        try {
          ytPlayerRef.current?.destroy();
        } catch {
          // Ignore
        }
        try {
          mediaSourceRef.current?.disconnect();
          analyserRef.current?.disconnect();
          void audioCtxRef.current?.close();
        } catch {
          // Ignore
        }
      };
    }, []);

    return (
      <>
        <audio
          ref={audioRef}
          className="hidden"
          aria-hidden="true"
          preload="metadata"
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            const now = Date.now();
            // Throttle to ~1Hz and avoid waking React UI while screen is off
            if (document.hidden || now - lastPositionReportTsRef.current < 900) {
              return;
            }
            lastPositionReportTsRef.current = now;
            const cur = el.currentTime || 0;
            const dur = el.duration || 0;
            callbacksRef.current.onTimeUpdate(cur, dur);
            if ('mediaSession' in navigator && Number.isFinite(dur) && dur > 0) {
              try {
                navigator.mediaSession.setPositionState({
                  duration: dur,
                  playbackRate: 1,
                  position: Math.min(cur, dur),
                });
              } catch {
                // Ignore unsupported position state
              }
            }
          }}
          onPlay={() => callbacksRef.current.onPlayStateChange(true)}
          onPause={() => callbacksRef.current.onPlayStateChange(false)}
          onEnded={() => callbacksRef.current.onEnded()}
        />
        <div
          ref={ytHostRef}
          aria-hidden="true"
          style={{
            position: 'fixed',
            bottom: 0,
            right: 0,
            width: 200,
            height: 200,
            opacity: 0.001,
            pointerEvents: 'none',
            overflow: 'hidden',
            zIndex: 0,
          }}
        />
      </>
    );
  }
);

