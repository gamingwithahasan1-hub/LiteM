import { Pause, Play, Power, SkipForward } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { resolveCoverPalette, type CoverPalette } from '../lib/coverColor';
import type { MusicTrack } from '../types/music';
import { Artwork } from './Artwork';
import type { FrequencyReadResult } from './AudioEngine';
import {
  MusicVisualizer,
  VISUALIZER_THEMES,
  type ActiveVisualizerStyle,
  type VisualizerPreset,
  type VisualizerTheme,
} from './MusicVisualizer';

interface SleepModeViewProps {
  track: MusicTrack | null;
  isPlaying: boolean;
  volume: number;
  notice: string | null;
  visualizerMode: VisualizerPreset;
  visualizerTheme: VisualizerTheme;
  onSelectVisualizerMode: (mode: VisualizerPreset) => void;
  onSelectVisualizerTheme: (theme: VisualizerTheme) => void;
  getFrequencyData: (target: Uint8Array<ArrayBuffer>) => FrequencyReadResult;
  onTogglePlay: () => void;
  onNext: () => void;
  onExit: () => void;
}

const MODE_OPTIONS: Array<{ id: VisualizerPreset; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'auto', label: 'Auto' },
  { id: 'silk', label: 'Silk' },
  { id: 'orb', label: 'Orb' },
  { id: 'strings', label: 'Strings' },
];

const AUTO_STYLES: ActiveVisualizerStyle[] = ['silk', 'orb', 'strings'];
const MANUAL_THEMES = Object.values(VISUALIZER_THEMES);

function pickStyleForTrack(track: MusicTrack | null, prevStyle?: ActiveVisualizerStyle | null): ActiveVisualizerStyle {
  if (!track) return 'silk';
  const text = `${track.title} ${track.artist}`.toLowerCase();
  let candidate: ActiveVisualizerStyle | null = null;
  if (/\b(acoustic|guitar|piano|unplugged|violin|strings|ballad|instrumental|live)\b/.test(text)) {
    candidate = 'strings';
  } else if (/\b(phonk|edm|synth|bass|remix|club|trap|beat|electronic|night|8d|workout)\b/.test(text)) {
    candidate = 'orb';
  } else if (/\b(lofi|lo-fi|chill|slowed|reverb|ambient|sleep|dream|calm)\b/.test(text)) {
    candidate = 'silk';
  }

  let h = 2166136261;
  const seed = `${track.videoId}|${track.title}`;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hashed = AUTO_STYLES[(h >>> 0) % AUTO_STYLES.length];
  let chosen = candidate || hashed;

  // Ensure consecutive songs visibly change style in Auto mode
  if (prevStyle && chosen === prevStyle) {
    const idx = AUTO_STYLES.indexOf(chosen);
    chosen = AUTO_STYLES[(idx + 1) % AUTO_STYLES.length];
  }
  return chosen;
}

export function SleepModeView({
  track,
  isPlaying,
  volume,
  notice,
  visualizerMode,
  visualizerTheme,
  onSelectVisualizerMode,
  onSelectVisualizerTheme,
  getFrequencyData,
  onTogglePlay,
  onNext,
  onExit,
}: SleepModeViewProps) {
  const [coverPalette, setCoverPalette] = useState<CoverPalette | null>(null);
  const autoTrackHistoryRef = useRef<{ videoId: string; style: ActiveVisualizerStyle } | null>(null);

  const resolvedStyle: ActiveVisualizerStyle = useMemo(() => {
    if (visualizerMode !== 'auto' && visualizerMode !== 'off') {
      return visualizerMode;
    }
    const vid = track?.videoId || '';
    if (autoTrackHistoryRef.current?.videoId === vid) {
      return autoTrackHistoryRef.current.style;
    }
    const nextStyle = pickStyleForTrack(track, autoTrackHistoryRef.current?.style);
    if (vid) {
      autoTrackHistoryRef.current = { videoId: vid, style: nextStyle };
    }
    return nextStyle;
  }, [track, visualizerMode]);

  // Extract dominant & secondary colors from the song's cover art automatically
  useEffect(() => {
    if (visualizerMode === 'off' || !track) return;
    let active = true;
    void resolveCoverPalette(track.thumbnail, track.videoId).then((pal) => {
      if (active) setCoverPalette(pal);
    });
    return () => {
      active = false;
    };
  }, [track?.thumbnail, track?.videoId, visualizerMode]);

  const activePalette =
    visualizerTheme === 'auto'
      ? coverPalette || VISUALIZER_THEMES.midnight
      : VISUALIZER_THEMES[visualizerTheme];

  const primaryRgb = `${activePalette.primary[0]}, ${activePalette.primary[1]}, ${activePalette.primary[2]}`;
  const secondaryRgb = `${activePalette.secondary[0]}, ${activePalette.secondary[1]}, ${activePalette.secondary[2]}`;

  return (
    <div className="fixed inset-0 z-50 bg-black text-neutral-200 flex flex-col items-center justify-center p-6 select-none overflow-hidden">
      {/* Optional modern canvas visualizer background */}
      <MusicVisualizer
        enabled={visualizerMode !== 'off'}
        preset={resolvedStyle}
        theme={visualizerTheme}
        customPalette={coverPalette}
        isPlaying={isPlaying}
        volume={volume}
        trackSeed={`${track?.videoId || 'litem'}:${track?.title || ''}`}
        getFrequencyData={getFrequencyData}
      />

      {/* Center focal player with strictly 3 Sleep transport controls */}
      <div className="relative z-10 w-full max-w-md flex flex-col items-center text-center space-y-8">
        {track && (
          <Artwork
            src={track.thumbnail}
            alt={track.title}
            seed={track.videoId}
            className="w-16 h-16 rounded-2xl border border-white/10 opacity-85"
          />
        )}

        <div className="space-y-1.5 w-full px-2">
          <p className="font-display text-lg font-semibold tracking-tight text-neutral-100 truncate">
            {track ? track.title : 'Starting Auto-Radio...'}
          </p>
          <p className="text-sm text-neutral-500 truncate">
            {notice || (track ? track.artist : 'Curating from your plays')}
          </p>
        </div>

        <div className="flex items-center justify-center gap-5">
          <button
            type="button"
            disabled={!track}
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            style={
              visualizerMode !== 'off' && isPlaying
                ? { borderColor: `rgba(${primaryRgb}, 0.55)` }
                : undefined
            }
            className="w-14 h-14 rounded-full border border-white/15 bg-[#0c0c0f]/90 text-neutral-100 flex items-center justify-center hover:border-white/35 transition-colors disabled:opacity-40"
          >
            {isPlaying ? (
              <Pause className="w-5 h-5 fill-current" />
            ) : (
              <Play className="w-5 h-5 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            disabled={!track}
            onClick={onNext}
            aria-label="Next track"
            className="w-12 h-12 rounded-full border border-white/10 bg-[#0c0c0f]/85 text-neutral-400 flex items-center justify-center hover:border-white/25 hover:text-neutral-100 transition-colors disabled:opacity-40"
          >
            <SkipForward className="w-4 h-4 fill-current" />
          </button>

          <button
            type="button"
            onClick={onExit}
            aria-label="Wake from Sleep Mode"
            className="inline-flex items-center gap-2 h-12 px-5 rounded-full border border-white/10 bg-[#0c0c0f]/85 text-xs font-medium text-neutral-400 hover:border-white/25 hover:text-neutral-100 transition-colors whitespace-nowrap"
          >
            <Power className="w-3.5 h-3.5" />
            <span>Wake</span>
          </button>
        </div>
      </div>

      {/* Quiet unobtrusive bottom ambient visualizer bar (dims at rest so OLED stays calm) */}
      <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 px-2.5 py-1.5 rounded-xl border border-white/[0.08] bg-[#0a0a0c]/85 opacity-75 hover:opacity-100 focus-within:opacity-100 transition-opacity max-w-[94vw] overflow-x-auto">
        <div className="flex items-center gap-0.5 shrink-0" role="group" aria-label="Visualizer style">
          {MODE_OPTIONS.map((opt) => {
            const active = visualizerMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSelectVisualizerMode(opt.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white/12 text-white'
                    : 'text-neutral-500 hover:text-neutral-200'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {visualizerMode !== 'off' && (
          <>
            <span className="w-px h-3.5 bg-white/10 shrink-0" aria-hidden="true" />
            <div className="flex items-center gap-1.5 pr-1 shrink-0" role="group" aria-label="Visualizer theme">
              <button
                type="button"
                onClick={() => onSelectVisualizerTheme('auto')}
                title="Auto · Match song cover photo"
                aria-label="Auto match cover color"
                aria-pressed={visualizerTheme === 'auto'}
                style={{
                  background: `linear-gradient(135deg, rgb(${primaryRgb}) 0%, rgb(${secondaryRgb}) 100%)`,
                }}
                className={`px-2 py-0.5 rounded-md text-[10px] font-semibold tracking-tight text-black/85 transition-transform whitespace-nowrap shrink-0 ${
                  visualizerTheme === 'auto'
                    ? 'ring-2 ring-white ring-offset-1 ring-offset-[#0a0a0c]'
                    : 'opacity-65 hover:opacity-95'
                }`}
              >
                Auto
              </button>
              {MANUAL_THEMES.map((t) => {
                const selected = visualizerTheme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSelectVisualizerTheme(t.id)}
                    title={`${t.label} theme`}
                    aria-label={`${t.label} color theme`}
                    aria-pressed={selected}
                    style={{ backgroundColor: t.swatch }}
                    className={`w-3.5 h-3.5 rounded-full transition-transform shrink-0 ${
                      selected
                        ? 'ring-2 ring-white ring-offset-2 ring-offset-[#0a0a0c] scale-110'
                        : 'opacity-50 hover:opacity-90'
                    }`}
                  />
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
