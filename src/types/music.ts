export type ThemeMode = 'dark' | 'light';
export type AudioQuality = 'eco' | 'balanced' | 'high';
export type RepeatMode = 'off' | 'all' | 'one';
export type NavTab = 'home' | 'search' | 'library' | 'settings';

export interface MusicTrack {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  thumbnail: string;
  durationSec: number;
  durationText: string;
}

export interface HomeSection {
  title: string;
  tracks: MusicTrack[];
}

export interface TrackStat {
  ownerId: string;
  videoId: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  durationSec: number;
  playCount: number;
  liked: boolean;
  lastPlayedAt: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  photoUrl?: string;
  theme: ThemeMode;
  ecoMode: boolean;
  audioQuality: AudioQuality;
}

export interface UserPlaylist {
  id: string;
  ownerId: string;
  name: string;
  trackCount: number;
}
