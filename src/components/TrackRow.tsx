import { Heart, ListPlus, Pause, Play, Plus } from 'lucide-react';
import { useState } from 'react';
import type { MusicTrack, UserPlaylist } from '../types/music';
import { Artwork } from './Artwork';

interface TrackRowProps {
  track: MusicTrack;
  index?: number;
  isCurrent: boolean;
  isPlaying: boolean;
  isLiked: boolean;
  playCount?: number;
  playlists: UserPlaylist[];
  canSaveToLibrary: boolean;
  onPlay: (track: MusicTrack) => void;
  onToggleLike: (track: MusicTrack) => void;
  onAddToQueue: (track: MusicTrack) => void;
  onAddToPlaylist: (playlistId: string, track: MusicTrack) => void;
  onRemoveFromPlaylist?: (videoId: string) => void;
}

export function TrackRow({
  track,
  index,
  isCurrent,
  isPlaying,
  isLiked,
  playCount,
  playlists,
  canSaveToLibrary,
  onPlay,
  onToggleLike,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromPlaylist,
}: TrackRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div
      className={`group relative flex items-center gap-3 px-2.5 py-2 rounded-lg transition-colors ${
        isCurrent
          ? 'bg-rose-500/[0.09] text-rose-500 dark:text-rose-400'
          : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
      }`}
    >
      {typeof index === 'number' && (
        <span className="w-6 text-right font-mono-num text-xs text-neutral-400 dark:text-neutral-500 shrink-0">
          {index + 1}
        </span>
      )}

      <button
        type="button"
        onClick={() => onPlay(track)}
        aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
        className="relative flex items-center gap-3 flex-1 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 rounded-md active:scale-[0.995] transition-transform"
      >
        <div className="relative shrink-0">
          <Artwork
            src={track.thumbnail}
            alt={track.title}
            seed={track.videoId}
            className="w-10 h-10 rounded-md border border-black/[0.06] dark:border-white/[0.06]"
          />
          <span
            className={`absolute inset-0 flex items-center justify-center rounded-md bg-black/55 text-white transition-opacity ${
              isCurrent ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            {isCurrent && isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <p
            className={`text-sm font-medium truncate ${
              isCurrent
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-neutral-900 dark:text-neutral-100'
            }`}
          >
            {track.title}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
            {track.artist}
            {track.album ? ` · ${track.album}` : ''}
            {typeof playCount === 'number' && playCount > 0 ? ` · ${playCount} plays` : ''}
          </p>
        </div>
      </button>

      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={() => onAddToQueue(track)}
          title="Add to queue"
          aria-label={`Add ${track.title} to queue`}
          className="w-8 h-8 flex items-center justify-center rounded-md text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.06] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
        >
          <ListPlus className="w-4 h-4" />
        </button>

        {canSaveToLibrary && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              title="Add to playlist"
              aria-label={`Add ${track.title} to playlist`}
              className="w-8 h-8 flex items-center justify-center rounded-md text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.06] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
            >
              <Plus className="w-4 h-4" />
            </button>
            {menuOpen && (
              <div
                onMouseLeave={() => setMenuOpen(false)}
                className="absolute right-0 top-9 z-30 w-48 rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-[#161A21] py-1.5 shadow-lg"
              >
                <p className="px-3 py-1 text-xs font-medium text-neutral-500 dark:text-neutral-400">
                  Add to playlist
                </p>
                {playlists.length === 0 ? (
                  <p className="px-3 py-1.5 text-xs text-neutral-400">
                    Create a playlist in Library first
                  </p>
                ) : (
                  playlists.map((pl) => (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => {
                        onAddToPlaylist(pl.id, track);
                        setMenuOpen(false);
                      }}
                      className="w-full text-left px-3 py-1.5 text-xs text-neutral-800 dark:text-neutral-200 hover:bg-black/5 dark:hover:bg-white/5 truncate"
                    >
                      {pl.name}
                    </button>
                  ))
                )}
                {onRemoveFromPlaylist && (
                  <button
                    type="button"
                    onClick={() => {
                      onRemoveFromPlaylist(track.videoId);
                      setMenuOpen(false);
                    }}
                    className="w-full text-left px-3 py-1.5 text-xs text-rose-500 hover:bg-rose-500/10 border-t border-black/5 dark:border-white/5 mt-1 pt-1.5"
                  >
                    Remove from playlist
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => onToggleLike(track)}
          aria-label={isLiked ? `Unlike ${track.title}` : `Like ${track.title}`}
          className={`w-8 h-8 flex items-center justify-center rounded-md transition-colors ${
            isLiked
              ? 'text-rose-500 opacity-100'
              : 'text-neutral-400 hover:text-rose-500 opacity-0 group-hover:opacity-100 focus:opacity-100'
          }`}
        >
          <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
        </button>

        <span className="w-11 text-right font-mono-num text-xs text-neutral-500 dark:text-neutral-400">
          {track.durationText}
        </span>
      </div>
    </div>
  );
}
