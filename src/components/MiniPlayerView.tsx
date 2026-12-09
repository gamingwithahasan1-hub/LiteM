import {
  ChevronDown,
  ChevronUp,
  Disc3,
  FastForward,
  FolderPlus,
  GripVertical,
  Heart,
  ListMusic,
  Maximize2,
  MoonStar,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Rewind,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import type { MusicTrack, RepeatMode, UserPlaylist } from '../types/music';
import { Artwork } from './Artwork';

interface MiniPlayerViewProps {
  track: MusicTrack | null;
  isPlaying: boolean;
  isLiked: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  notice: string | null;
  queue: MusicTrack[];
  suggestedTracks: MusicTrack[];
  playlists: UserPlaylist[];
  canSaveToLibrary: boolean;
  isTrackLiked: (videoId: string) => boolean;
  onExpand: () => void;
  onSleepMode: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (sec: number) => void;
  onToggleLikeTrack: (track: MusicTrack) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleMute: () => void;
  onVolumeChange: (val: number) => void;
  onPlayFromQueue: (index: number) => void;
  onRemoveFromQueue: (index: number) => void;
  onReorderQueue: (fromIndex: number, toIndex: number) => void;
  onInsertToQueue: (track: MusicTrack, index?: number) => void;
  onCreatePlaylist: (name: string) => Promise<UserPlaylist | null>;
  onAddToPlaylist: (playlistId: string, track: MusicTrack) => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export function MiniPlayerView({
  track,
  isPlaying,
  isLiked,
  currentTime,
  duration,
  volume,
  muted,
  shuffle,
  repeat,
  notice,
  queue,
  suggestedTracks,
  playlists,
  canSaveToLibrary,
  isTrackLiked,
  onExpand,
  onSleepMode,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onToggleLikeTrack,
  onToggleShuffle,
  onCycleRepeat,
  onToggleMute,
  onVolumeChange,
  onPlayFromQueue,
  onRemoveFromQueue,
  onReorderQueue,
  onInsertToQueue,
  onCreatePlaylist,
  onAddToPlaylist,
}: MiniPlayerViewProps) {
  const [queueOpen, setQueueOpen] = useState(false);
  const [addTrayOpen, setAddTrayOpen] = useState(false);
  const [newPlaylistOpen, setNewPlaylistOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [playlistTargetKey, setPlaylistTargetKey] = useState<string | null>(null);
  const [playlistTargetTrack, setPlaylistTargetTrack] = useState<MusicTrack | null>(null);

  const [draggedQueueIdx, setDraggedQueueIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [draggingExternalTrack, setDraggingExternalTrack] = useState<MusicTrack | null>(null);
  const queueContainerRef = useRef<HTMLDivElement | null>(null);
  const handledQueueDropRef = useRef(false);

  const safeDuration = Math.max(1, duration);
  const progressPct = Math.min(100, Math.max(0, (currentTime / safeDuration) * 100));

  const queuedIds = new Set(queue.map((t) => t.videoId));
  const addableSuggestions = suggestedTracks.filter(
    (t) => t.videoId !== track?.videoId && !queuedIds.has(t.videoId)
  );

  const handleQueueContainerDrop = (e: React.DragEvent, targetIndex?: number) => {
    e.preventDefault();
    e.stopPropagation();
    handledQueueDropRef.current = true;

    const finalTarget = typeof targetIndex === 'number' ? targetIndex : queue.length;

    if (draggedQueueIdx !== null) {
      if (draggedQueueIdx !== finalTarget) {
        const clampedTarget =
          finalTarget > draggedQueueIdx ? Math.max(0, finalTarget - 1) : finalTarget;
        if (draggedQueueIdx !== clampedTarget) {
          onReorderQueue(draggedQueueIdx, clampedTarget);
        }
      }
      setDraggedQueueIdx(null);
      setDragOverIdx(null);
      return;
    }

    let incoming: MusicTrack | null = draggingExternalTrack;
    if (!incoming) {
      const raw = e.dataTransfer.getData('application/x-litem-track');
      if (raw) {
        try {
          incoming = JSON.parse(raw) as MusicTrack;
        } catch {
          incoming = null;
        }
      }
    }

    if (incoming && incoming.videoId) {
      onInsertToQueue(incoming, targetIndex);
    }
    setDraggingExternalTrack(null);
    setDragOverIdx(null);
  };

  const handleQueueItemDragEnd = (idx: number, e: React.DragEvent) => {
    const box = queueContainerRef.current?.getBoundingClientRect();
    const hasCoords = e.clientX > 0 || e.clientY > 0;
    const droppedOutsideByCoords =
      hasCoords &&
      box &&
      (e.clientX < box.left - 8 ||
        e.clientX > box.right + 8 ||
        e.clientY < box.top - 8 ||
        e.clientY > box.bottom + 8);

    if (!handledQueueDropRef.current && droppedOutsideByCoords) {
      onRemoveFromQueue(idx);
    }

    handledQueueDropRef.current = false;
    setDraggedQueueIdx(null);
    setDragOverIdx(null);
  };

  const submitCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newPlaylistName.trim();
    if (!trimmed || creatingPlaylist) return;
    setCreatingPlaylist(true);
    try {
      const created = await onCreatePlaylist(trimmed);
      if (created && playlistTargetTrack) {
        onAddToPlaylist(created.id, playlistTargetTrack);
      }
      setNewPlaylistName('');
      setNewPlaylistOpen(false);
      setPlaylistTargetKey(null);
      setPlaylistTargetTrack(null);
    } finally {
      setCreatingPlaylist(false);
    }
  };

  const openPlaylistPicker = (key: string, targetTrack: MusicTrack) => {
    if (playlistTargetKey === key) {
      setPlaylistTargetKey(null);
      setPlaylistTargetTrack(null);
      return;
    }
    setPlaylistTargetKey(key);
    setPlaylistTargetTrack(targetTrack);
  };

  return (
    <div
      onDragOver={(e) => {
        if (draggedQueueIdx !== null) e.preventDefault();
      }}
      onDrop={(e) => {
        if (draggedQueueIdx !== null && !handledQueueDropRef.current) {
          e.preventDefault();
          handledQueueDropRef.current = true;
          onRemoveFromQueue(draggedQueueIdx);
          setDraggedQueueIdx(null);
          setDragOverIdx(null);
        }
      }}
      className="flex-1 min-h-0 flex flex-col items-center justify-center p-3 sm:p-5 bg-[#F1F3F5] dark:bg-black overflow-y-auto"
    >
      <div className="w-full max-w-lg rounded-2xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#121212] overflow-hidden flex flex-col max-h-full">
        {/* Top bar */}
        <div className="px-4 sm:px-5 py-3 flex items-center justify-between gap-2 border-b border-black/[0.06] dark:border-white/[0.06] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-full bg-rose-600 text-white flex items-center justify-center shrink-0">
              <Disc3 className="w-3.5 h-3.5" />
            </div>
            <span className="font-display text-sm font-semibold tracking-tight truncate">
              LiteM Mini
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setQueueOpen((v) => !v)}
              title="Open Up Next Queue"
              aria-expanded={queueOpen}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                queueOpen
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-500'
                  : 'border-black/10 dark:border-white/10 text-neutral-700 dark:text-neutral-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
              }`}
            >
              <ListMusic className="w-3.5 h-3.5" />
              <span>Up Next</span>
              <span className="font-mono-num text-[11px] opacity-75">{queue.length}</span>
            </button>
            <button
              type="button"
              onClick={onSleepMode}
              title="Ultra-lite black Sleep Mode"
              aria-label="Enter Sleep Mode"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-black/10 dark:border-white/10 text-neutral-700 dark:text-neutral-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
            >
              <MoonStar className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sleep</span>
            </button>
            <button
              type="button"
              onClick={onExpand}
              title="Return to Full Player"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-black/10 dark:border-white/10 text-neutral-700 dark:text-neutral-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Full</span>
            </button>
          </div>
        </div>

        {/* Artwork & Metadata */}
        <div className="p-5 space-y-4 shrink-0">
          <div className="flex items-center gap-3.5">
            {track ? (
              <Artwork
                src={track.thumbnail}
                alt={track.title}
                seed={track.videoId}
                className="w-20 h-20 rounded-xl border border-black/10 dark:border-white/10"
              />
            ) : (
              <div className="w-20 h-20 rounded-xl border border-black/10 dark:border-white/10 bg-neutral-100 dark:bg-[#18181B] flex items-center justify-center text-neutral-400 shrink-0">
                <Disc3 className="w-7 h-7" />
              </div>
            )}

            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="font-display text-base font-semibold truncate text-neutral-900 dark:text-white">
                {track ? track.title : 'Nothing playing'}
              </h2>
              <p className="text-sm text-neutral-500 dark:text-neutral-400 truncate">
                {notice || (track ? track.artist : 'Expand to pick a song')}
              </p>
              <p className="text-xs text-neutral-400 dark:text-neutral-500 font-mono-num truncate">
                {track
                  ? `${queue.length} in queue${track.album ? ` · ${track.album}` : ''}`
                  : 'Low-memory mode active'}
              </p>
            </div>

            {track && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => openPlaylistPicker('current', track)}
                  title="Add current song to playlist"
                  aria-label="Add current song to playlist"
                  className={`p-2 rounded-lg border border-black/[0.08] dark:border-white/[0.08] transition-colors ${
                    playlistTargetKey === 'current'
                      ? 'text-rose-500 bg-rose-500/10 border-rose-500/20'
                      : 'text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
                  }`}
                >
                  <Plus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onToggleLikeTrack(track)}
                  aria-label={isLiked ? 'Unlike current track' : 'Like current track'}
                  className={`p-2 rounded-lg border border-black/[0.08] dark:border-white/[0.08] transition-colors ${
                    isLiked
                      ? 'text-rose-500 bg-rose-500/10 border-rose-500/20'
                      : 'text-neutral-400 hover:text-rose-500'
                  }`}
                >
                  <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
                </button>
              </div>
            )}
          </div>

          {/* Inline Playlist Picker for Current Track */}
          {playlistTargetKey === 'current' && track && (
            <div className="rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-[#F8F9FA] dark:bg-[#18181B] p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                  Save &ldquo;{track.title}&rdquo; to playlist
                </span>
                <button
                  type="button"
                  onClick={() => setPlaylistTargetKey(null)}
                  className="text-neutral-400 hover:text-neutral-700 dark:hover:text-white"
                  aria-label="Close playlist picker"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {!canSaveToLibrary ? (
                <p className="text-xs text-neutral-500">
                  Sign in with Google from Full Player to create and save playlists.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {playlists.map((pl) => (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => {
                          onAddToPlaylist(pl.id, track);
                          setPlaylistTargetKey(null);
                        }}
                        className="px-2.5 py-1 rounded-md text-xs font-medium bg-white dark:bg-[#232328] border border-black/[0.08] dark:border-white/[0.08] hover:border-rose-500/40 truncate max-w-[160px]"
                      >
                        + {pl.name}
                      </button>
                    ))}
                  </div>
                  <form onSubmit={(e) => void submitCreatePlaylist(e)} className="flex gap-1.5">
                    <input
                      type="text"
                      value={newPlaylistName}
                      onChange={(e) => setNewPlaylistName(e.target.value)}
                      maxLength={80}
                      placeholder="Or create new playlist..."
                      className="flex-1 h-8 px-2.5 rounded-md border border-black/10 dark:border-white/10 bg-white dark:bg-[#121212] text-xs focus:outline-none focus:border-rose-500"
                    />
                    <button
                      type="submit"
                      disabled={!newPlaylistName.trim() || creatingPlaylist}
                      className="px-3 h-8 rounded-md text-xs font-semibold bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                    >
                      Create
                    </button>
                  </form>
                </>
              )}
            </div>
          )}

          {/* Seek Bar */}
          <div className="space-y-1">
            <input
              type="range"
              min={0}
              max={safeDuration}
              value={Math.min(currentTime, safeDuration)}
              disabled={!track}
              onChange={(e) => onSeek(Number(e.target.value))}
              aria-label="Seek track progress"
              style={{
                background: `linear-gradient(to right, #e11d48 ${progressPct}%, rgba(148,163,184,0.22) ${progressPct}%)`,
              }}
              className="litem-slider w-full cursor-pointer disabled:opacity-40"
            />
            <div className="flex items-center justify-between font-mono-num text-[11px] text-neutral-500 dark:text-neutral-400">
              <span>{formatTime(currentTime)}</span>
              <span>{formatTime(duration)}</span>
            </div>
          </div>

          {/* Primary Transport */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onToggleShuffle}
              aria-label="Toggle shuffle"
              className={`p-2 rounded-lg transition-colors ${
                shuffle
                  ? 'text-rose-500 bg-rose-500/10'
                  : 'text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
              }`}
            >
              <Shuffle className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!track}
                onClick={() => onSeek(Math.max(0, currentTime - 10))}
                title="Rewind 10s"
                aria-label="Rewind 10 seconds"
                className="p-2 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.06] disabled:opacity-40"
              >
                <Rewind className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={!track}
                onClick={onPrev}
                aria-label="Previous track"
                className="p-2 rounded-lg text-neutral-700 dark:text-neutral-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] disabled:opacity-40"
              >
                <SkipBack className="w-4 h-4 fill-current" />
              </button>
              <button
                type="button"
                disabled={!track}
                onClick={onTogglePlay}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                className="w-11 h-11 rounded-full bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:scale-[1.03] active:scale-[0.97] flex items-center justify-center transition-transform disabled:opacity-40"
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
                className="p-2 rounded-lg text-neutral-700 dark:text-neutral-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] disabled:opacity-40"
              >
                <SkipForward className="w-4 h-4 fill-current" />
              </button>
              <button
                type="button"
                disabled={!track}
                onClick={() => onSeek(currentTime + 10)}
                title="Fast forward 10s"
                aria-label="Fast forward 10 seconds"
                className="p-2 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.06] disabled:opacity-40"
              >
                <FastForward className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={onCycleRepeat}
              aria-label={`Repeat mode: ${repeat}`}
              className={`p-2 rounded-lg transition-colors ${
                repeat !== 'off'
                  ? 'text-rose-500 bg-rose-500/10'
                  : 'text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
              }`}
            >
              {repeat === 'one' ? (
                <Repeat1 className="w-4 h-4" />
              ) : (
                <Repeat className="w-4 h-4" />
              )}
            </button>
          </div>

          {/* Volume */}
          <div className="flex items-center gap-3 pt-2 border-t border-black/[0.06] dark:border-white/[0.06]">
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? 'Unmute' : 'Mute'}
              className="p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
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
              value={muted ? 0 : volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              aria-label="Volume"
              style={{
                background: `linear-gradient(to right, #e11d48 ${muted ? 0 : volume}%, rgba(148,163,184,0.22) ${muted ? 0 : volume}%)`,
              }}
              className="litem-slider flex-1 cursor-pointer"
            />
            <span className="font-mono-num text-[11px] text-neutral-400 w-8 text-right">
              {muted ? 0 : volume}%
            </span>
          </div>
        </div>

        {/* Expandable Interactive Up Next Queue Drawer */}
        {queueOpen && (
          <div className="border-t border-black/[0.07] dark:border-white/[0.07] bg-[#F8F9FA] dark:bg-[#18181B] flex flex-col min-h-0 max-h-[340px]">
            {/* Queue Controls Bar */}
            <div className="px-4 py-2.5 flex items-center justify-between gap-2 border-b border-black/[0.06] dark:border-white/[0.06] shrink-0">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-100">
                  Up Next ({queue.length})
                </p>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                  Drag to reorder · Drag out or click × to remove
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setAddTrayOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                    addTrayOpen
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-500'
                      : 'border-black/10 dark:border-white/10 bg-white dark:bg-[#232328] text-neutral-700 dark:text-neutral-200 hover:border-rose-500/40'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add songs</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlaylistTargetTrack(null);
                    setNewPlaylistOpen((v) => !v);
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                    newPlaylistOpen
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-500'
                      : 'border-black/10 dark:border-white/10 bg-white dark:bg-[#232328] text-neutral-700 dark:text-neutral-200 hover:border-rose-500/40'
                  }`}
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>Playlist</span>
                </button>
              </div>
            </div>

            {/* Quick Create Playlist Form */}
            {newPlaylistOpen && (
              <div className="px-4 py-2.5 border-b border-black/[0.06] dark:border-white/[0.06] bg-white dark:bg-[#121212] shrink-0">
                {!canSaveToLibrary ? (
                  <p className="text-xs text-neutral-500">
                    Sign in with Google in Full Player to create playlists.
                  </p>
                ) : (
                  <form onSubmit={(e) => void submitCreatePlaylist(e)} className="flex gap-2">
                    <input
                      type="text"
                      value={newPlaylistName}
                      onChange={(e) => setNewPlaylistName(e.target.value)}
                      maxLength={80}
                      placeholder="New playlist name..."
                      className="flex-1 h-8 px-2.5 rounded-md border border-black/10 dark:border-white/10 bg-[#F8F9FA] dark:bg-[#18181B] text-xs focus:outline-none focus:border-rose-500"
                    />
                    <button
                      type="submit"
                      disabled={!newPlaylistName.trim() || creatingPlaylist}
                      className="px-3 h-8 rounded-md text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white disabled:opacity-50 whitespace-nowrap"
                    >
                      Create
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* Collapsible Drag-In / Quick-Add Tray */}
            {addTrayOpen && (
              <div className="px-3 py-2 border-b border-black/[0.06] dark:border-white/[0.06] bg-white/60 dark:bg-[#141417] max-h-36 overflow-y-auto shrink-0 space-y-1">
                <p className="px-1 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                  Drag any song into the queue below or click +
                </p>
                {addableSuggestions.length === 0 ? (
                  <p className="px-1 py-2 text-xs text-neutral-500">
                    No extra tracks available right now.
                  </p>
                ) : (
                  addableSuggestions.slice(0, 12).map((item) => (
                    <div
                      key={item.videoId}
                      draggable
                      onDragStart={(e) => {
                        setDraggingExternalTrack(item);
                        setDraggedQueueIdx(null);
                        e.dataTransfer.effectAllowed = 'copy';
                        e.dataTransfer.setData('application/x-litem-track', JSON.stringify(item));
                      }}
                      onDragEnd={() => {
                        setDraggingExternalTrack(null);
                        setDragOverIdx(null);
                      }}
                      className="flex items-center gap-2 px-2 py-1 rounded-md hover:bg-black/[0.04] dark:hover:bg-white/[0.05] cursor-grab active:cursor-grabbing"
                    >
                      <GripVertical className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                      <Artwork
                        src={item.thumbnail}
                        alt={item.title}
                        seed={item.videoId}
                        className="w-7 h-7 rounded shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium truncate">{item.title}</p>
                        <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                          {item.artist}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onInsertToQueue(item)}
                        title={`Add ${item.title} to queue`}
                        aria-label={`Add ${item.title} to queue`}
                        className="p-1 rounded text-neutral-500 hover:text-rose-500 hover:bg-rose-500/10 shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* Queue Drop Container */}
            <div
              ref={queueContainerRef}
              onDragOver={(e) => {
                e.preventDefault();
                if (queue.length === 0) setDragOverIdx(0);
              }}
              onDrop={(e) => handleQueueContainerDrop(e, queue.length)}
              className="flex-1 overflow-y-auto p-2 space-y-1"
            >
              {queue.length === 0 ? (
                <div className="rounded-lg border border-dashed border-black/15 dark:border-white/15 py-6 px-4 text-center text-xs text-neutral-500">
                  Queue is empty. Drag songs here or click &ldquo;Add songs&rdquo; above.
                </div>
              ) : (
                queue.map((item, idx) => {
                  const liked = isTrackLiked(item.videoId);
                  const rowKey = `q_${item.videoId}_${idx}`;
                  const isBeingDragged = draggedQueueIdx === idx;
                  const isDropTarget = dragOverIdx === idx;
                  return (
                    <div key={`${item.videoId}_${idx}`} className="space-y-1">
                      <div
                        draggable
                        onDragStart={(e) => {
                          handledQueueDropRef.current = false;
                          setDraggedQueueIdx(idx);
                          setDraggingExternalTrack(null);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', String(idx));
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (dragOverIdx !== idx) setDragOverIdx(idx);
                        }}
                        onDrop={(e) => handleQueueContainerDrop(e, idx)}
                        onDragEnd={(e) => handleQueueItemDragEnd(idx, e)}
                        className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-lg transition-colors ${
                          isBeingDragged
                            ? 'opacity-45 bg-black/[0.04] dark:bg-white/[0.04]'
                            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                        } ${isDropTarget ? 'border-t-2 border-rose-500' : ''}`}
                      >
                        <span
                          title="Drag to reorder or drag out to remove"
                          className="p-0.5 text-neutral-400 cursor-grab active:cursor-grabbing shrink-0"
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </span>

                        <button
                          type="button"
                          onClick={() => onPlayFromQueue(idx)}
                          title={`Play ${item.title} now`}
                          className="flex items-center gap-2.5 flex-1 min-w-0 text-left"
                        >
                          <div className="relative shrink-0">
                            <Artwork
                              src={item.thumbnail}
                              alt={item.title}
                              seed={item.videoId}
                              className="w-8 h-8 rounded"
                            />
                            <span className="absolute inset-0 flex items-center justify-center rounded bg-black/50 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                              <Play className="w-3 h-3 fill-current ml-0.5" />
                            </span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium truncate text-neutral-900 dark:text-neutral-100">
                              {item.title}
                            </p>
                            <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                              {item.artist}
                            </p>
                          </div>
                        </button>

                        {/* Row Actions: Reorder Up/Down, Like, Add to Playlist, Remove/Skip */}
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => onReorderQueue(idx, idx - 1)}
                            title="Move up"
                            aria-label={`Move ${item.title} up`}
                            className="p-1 rounded text-neutral-400 hover:text-neutral-900 dark:hover:text-white disabled:opacity-25 hidden sm:inline-flex"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === queue.length - 1}
                            onClick={() => onReorderQueue(idx, idx + 1)}
                            title="Move down"
                            aria-label={`Move ${item.title} down`}
                            className="p-1 rounded text-neutral-400 hover:text-neutral-900 dark:hover:text-white disabled:opacity-25 hidden sm:inline-flex"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleLikeTrack(item)}
                            title={liked ? 'Remove from favorites' : 'Add to favorites'}
                            aria-label={liked ? `Unlike ${item.title}` : `Favorite ${item.title}`}
                            className={`p-1 rounded transition-colors ${
                              liked
                                ? 'text-rose-500'
                                : 'text-neutral-400 hover:text-rose-500'
                            }`}
                          >
                            <Heart className={`w-3.5 h-3.5 ${liked ? 'fill-current' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => openPlaylistPicker(rowKey, item)}
                            title="Add to playlist"
                            aria-label={`Add ${item.title} to playlist`}
                            className={`p-1 rounded transition-colors ${
                              playlistTargetKey === rowKey
                                ? 'text-rose-500'
                                : 'text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
                            }`}
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveFromQueue(idx)}
                            title="Skip / remove from queue"
                            aria-label={`Remove ${item.title} from queue`}
                            className="p-1 rounded text-neutral-400 hover:text-rose-500"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Inline Playlist Picker for this Queued Track */}
                      {playlistTargetKey === rowKey && (
                        <div className="mx-2 p-2.5 rounded-lg border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#121212] space-y-2">
                          {!canSaveToLibrary ? (
                            <p className="text-[11px] text-neutral-500">
                              Sign in with Google from Full Player to save to playlists.
                            </p>
                          ) : (
                            <>
                              <div className="flex flex-wrap gap-1">
                                {playlists.map((pl) => (
                                  <button
                                    key={pl.id}
                                    type="button"
                                    onClick={() => {
                                      onAddToPlaylist(pl.id, item);
                                      setPlaylistTargetKey(null);
                                    }}
                                    className="px-2 py-1 rounded text-[11px] font-medium bg-[#F8F9FA] dark:bg-[#232328] border border-black/[0.07] dark:border-white/[0.07] hover:border-rose-500/40 truncate max-w-[140px]"
                                  >
                                    + {pl.name}
                                  </button>
                                ))}
                              </div>
                              <form
                                onSubmit={(e) => void submitCreatePlaylist(e)}
                                className="flex gap-1.5"
                              >
                                <input
                                  type="text"
                                  value={newPlaylistName}
                                  onChange={(e) => setNewPlaylistName(e.target.value)}
                                  maxLength={80}
                                  placeholder="New playlist name..."
                                  className="flex-1 h-7 px-2 rounded border border-black/10 dark:border-white/10 bg-[#F8F9FA] dark:bg-[#18181B] text-[11px] focus:outline-none focus:border-rose-500"
                                />
                                <button
                                  type="submit"
                                  disabled={!newPlaylistName.trim() || creatingPlaylist}
                                  className="px-2.5 h-7 rounded text-[11px] font-semibold bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                                >
                                  Create &amp; add
                                </button>
                              </form>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
