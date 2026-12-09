import { Heart, ListPlus, Pause, Play } from 'lucide-react';
import type { MusicTrack } from '../types/music';
import { Artwork } from './Artwork';

interface TrackCardProps {
  track: MusicTrack;
  isCurrent: boolean;
  isPlaying: boolean;
  isLiked: boolean;
  onPlay: (track: MusicTrack) => void;
  onToggleLike: (track: MusicTrack) => void;
  onAddToQueue: (track: MusicTrack) => void;
}

export function TrackCard({
  track,
  isCurrent,
  isPlaying,
  isLiked,
  onPlay,
  onToggleLike,
  onAddToQueue,
}: TrackCardProps) {
  return (
    <div
      className={`group rounded-xl p-3 transition-colors ${
        isCurrent
          ? 'bg-rose-500/[0.10] dark:bg-white/[0.10]'
          : 'bg-white dark:bg-[#18181B] hover:bg-neutral-100 dark:hover:bg-[#222226]'
      }`}
    >
      <div className="relative mb-3">
        <button
          type="button"
          onClick={() => onPlay(track)}
          aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
          className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 rounded-lg"
        >
          <Artwork
            src={track.thumbnail}
            alt={track.title}
            seed={track.videoId}
            className="w-full aspect-square rounded-lg border border-black/[0.06] dark:border-white/[0.06]"
          />
          <span
            className={`absolute right-2.5 bottom-2.5 w-10 h-10 rounded-full bg-rose-600 text-white flex items-center justify-center transition-all duration-150 ${
              isCurrent
                ? 'opacity-100 translate-y-0'
                : 'opacity-0 translate-y-1.5 group-hover:opacity-100 group-hover:translate-y-0'
            }`}
          >
            {isCurrent && isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </span>
        </button>
      </div>

      <div className="flex items-start justify-between gap-1.5">
        <button
          type="button"
          onClick={() => onPlay(track)}
          className="min-w-0 flex-1 text-left"
        >
          <p
            className={`text-sm font-semibold truncate ${
              isCurrent
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-neutral-900 dark:text-neutral-100'
            }`}
          >
            {track.title}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
            {track.artist}
          </p>
        </button>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => onAddToQueue(track)}
            title="Add to queue"
            aria-label={`Add ${track.title} to queue`}
            className="p-1 rounded text-neutral-400 hover:text-neutral-900 dark:hover:text-white opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
          >
            <ListPlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onToggleLike(track)}
            aria-label={isLiked ? `Unlike ${track.title}` : `Like ${track.title}`}
            className={`p-1 rounded transition-opacity ${
              isLiked
                ? 'text-rose-500 opacity-100'
                : 'text-neutral-400 hover:text-rose-500 opacity-0 group-hover:opacity-100 focus:opacity-100'
            }`}
          >
            <Heart className={`w-3.5 h-3.5 ${isLiked ? 'fill-current' : ''}`} />
          </button>
        </div>
      </div>
    </div>
  );
}
