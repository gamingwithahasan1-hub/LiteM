import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  AudioQuality,
  MusicTrack,
  ThemeMode,
  TrackStat,
  UserPlaylist,
  UserProfile,
} from '../types/music';
import { isLowMemoryDevice } from './api';
import { db, handleFirestoreError, OperationType } from './firebase';

function sanitizeId(raw: string, maxLen: number): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, maxLen) || 'unknown';
}

function clampText(raw: string | undefined, maxLen: number, fallback = ''): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function toDateOrNull(value: unknown): Date | null {
  if (value instanceof Timestamp) return value.toDate();
  return null;
}

export async function ensureUserProfile(user: User): Promise<UserProfile> {
  const uid = sanitizeId(user.uid, 128);
  const profilePath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return {
        uid,
        displayName: clampText(data.displayName, 100, 'Listener'),
        photoUrl: clampText(data.photoUrl, 500),
        theme: data.theme === 'light' ? 'light' : 'dark',
        ecoMode: Boolean(data.ecoMode),
        audioQuality:
          data.audioQuality === 'eco' || data.audioQuality === 'high'
            ? data.audioQuality
            : 'balanced',
      };
    }

    const displayName = clampText(user.displayName || user.email?.split('@')[0], 100, 'Listener');
    const photoUrl = clampText(user.photoURL || '', 500);
    const lowMem = isLowMemoryDevice();
    const defaultQuality: AudioQuality = lowMem ? 'eco' : 'balanced';

    const payload: Record<string, unknown> = {
      uid,
      displayName,
      theme: 'dark',
      ecoMode: lowMem,
      audioQuality: defaultQuality,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (photoUrl) {
      payload.photoUrl = photoUrl;
    }

    await setDoc(ref, payload);
    return {
      uid,
      displayName,
      photoUrl,
      theme: 'dark',
      ecoMode: lowMem,
      audioQuality: defaultQuality,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }
}

export async function updateUserPreferences(
  uid: string,
  prefs: Partial<{ theme: ThemeMode; ecoMode: boolean; audioQuality: AudioQuality }>
): Promise<void> {
  const cleanUid = sanitizeId(uid, 128);
  const profilePath = `users/${cleanUid}`;
  const ref = doc(db, 'users', cleanUid);

  try {
    const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (prefs.theme === 'dark' || prefs.theme === 'light') patch.theme = prefs.theme;
    if (typeof prefs.ecoMode === 'boolean') patch.ecoMode = prefs.ecoMode;
    if (
      prefs.audioQuality === 'eco' ||
      prefs.audioQuality === 'balanced' ||
      prefs.audioQuality === 'high'
    ) {
      patch.audioQuality = prefs.audioQuality;
    }
    await updateDoc(ref, patch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, profilePath);
  }
}

export async function fetchUserTrackStats(uid: string): Promise<TrackStat[]> {
  const cleanUid = sanitizeId(uid, 128);
  const path = `users/${cleanUid}/trackStats`;
  try {
    const q = query(
      collection(db, 'users', cleanUid, 'trackStats'),
      where('ownerId', '==', cleanUid),
      orderBy('lastPlayedAt', 'desc'),
      limit(60)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        ownerId: cleanUid,
        videoId: String(data.videoId || d.id),
        title: clampText(data.title, 200, 'Untitled'),
        artist: clampText(data.artist, 150, 'Unknown Artist'),
        album: clampText(data.album, 150),
        thumbnail: clampText(data.thumbnail, 500),
        durationSec: Number(data.durationSec) || 0,
        playCount: Number(data.playCount) || 0,
        liked: Boolean(data.liked),
        lastPlayedAt: toDateOrNull(data.lastPlayedAt),
        createdAt: toDateOrNull(data.createdAt),
        updatedAt: toDateOrNull(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function recordTrackPlay(uid: string, track: MusicTrack): Promise<number> {
  const cleanUid = sanitizeId(uid, 128);
  const videoId = sanitizeId(track.videoId, 64);
  const path = `users/${cleanUid}/trackStats/${videoId}`;
  const ref = doc(db, 'users', cleanUid, 'trackStats', videoId);

  try {
    const snap = await getDoc(ref);
    const title = clampText(track.title, 200, 'Untitled');
    const artist = clampText(track.artist, 150, 'YouTube Music');
    const album = clampText(track.album, 150);
    const thumbnail = clampText(track.thumbnail, 500);
    const durationSec =
      Number.isFinite(track.durationSec) && track.durationSec >= 0
        ? Math.min(86400, Math.round(track.durationSec))
        : 0;

    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        ownerId: cleanUid,
        videoId,
        title,
        artist,
        durationSec,
        playCount: 1,
        liked: false,
        lastPlayedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (album) payload.album = album;
      if (thumbnail) payload.thumbnail = thumbnail;
      await setDoc(ref, payload);
      return 1;
    }

    const prevCount = Number(snap.data().playCount) || 0;
    const nextCount = prevCount + 1;
    const patch: Record<string, unknown> = {
      title,
      artist,
      durationSec,
      playCount: nextCount,
      lastPlayedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (album) patch.album = album;
    if (thumbnail) patch.thumbnail = thumbnail;
    await updateDoc(ref, patch);
    return nextCount;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function toggleTrackLike(
  uid: string,
  track: MusicTrack,
  liked: boolean
): Promise<void> {
  const cleanUid = sanitizeId(uid, 128);
  const videoId = sanitizeId(track.videoId, 64);
  const path = `users/${cleanUid}/trackStats/${videoId}`;
  const ref = doc(db, 'users', cleanUid, 'trackStats', videoId);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        ownerId: cleanUid,
        videoId,
        title: clampText(track.title, 200, 'Untitled'),
        artist: clampText(track.artist, 150, 'YouTube Music'),
        durationSec:
          Number.isFinite(track.durationSec) && track.durationSec >= 0
            ? Math.min(86400, Math.round(track.durationSec))
            : 0,
        playCount: 0,
        liked,
        lastPlayedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const album = clampText(track.album, 150);
      const thumbnail = clampText(track.thumbnail, 500);
      if (album) payload.album = album;
      if (thumbnail) payload.thumbnail = thumbnail;
      await setDoc(ref, payload);
    } else {
      await updateDoc(ref, {
        liked,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchUserPlaylists(uid: string): Promise<UserPlaylist[]> {
  const cleanUid = sanitizeId(uid, 128);
  const path = `users/${cleanUid}/playlists`;
  try {
    const q = query(
      collection(db, 'users', cleanUid, 'playlists'),
      where('ownerId', '==', cleanUid),
      limit(30)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ownerId: cleanUid,
      name: clampText(d.data().name, 80, 'Untitled Playlist'),
      trackCount: Number(d.data().trackCount) || 0,
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createUserPlaylist(uid: string, name: string): Promise<UserPlaylist> {
  const cleanUid = sanitizeId(uid, 128);
  const playlistId = `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const cleanName = clampText(name, 80, 'My Playlist');
  const path = `users/${cleanUid}/playlists/${playlistId}`;

  try {
    await setDoc(doc(db, 'users', cleanUid, 'playlists', playlistId), {
      ownerId: cleanUid,
      name: cleanName,
      trackCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id: playlistId,
      ownerId: cleanUid,
      name: cleanName,
      trackCount: 0,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteUserPlaylist(uid: string, playlistId: string): Promise<void> {
  const cleanUid = sanitizeId(uid, 128);
  const cleanPl = sanitizeId(playlistId, 128);
  const path = `users/${cleanUid}/playlists/${cleanPl}`;
  try {
    await deleteDoc(doc(db, 'users', cleanUid, 'playlists', cleanPl));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchPlaylistTracks(uid: string, playlistId: string): Promise<MusicTrack[]> {
  const cleanUid = sanitizeId(uid, 128);
  const cleanPl = sanitizeId(playlistId, 128);
  const path = `users/${cleanUid}/playlists/${cleanPl}/tracks`;
  try {
    const q = query(
      collection(db, 'users', cleanUid, 'playlists', cleanPl, 'tracks'),
      where('ownerId', '==', cleanUid),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const dur = Number(data.durationSec) || 0;
      const m = Math.floor(dur / 60);
      const s = Math.floor(dur % 60);
      return {
        videoId: String(data.videoId || d.id),
        title: clampText(data.title, 200, 'Untitled'),
        artist: clampText(data.artist, 150, 'YouTube Music'),
        album: clampText(data.album, 150),
        thumbnail: clampText(data.thumbnail, 500),
        durationSec: dur,
        durationText: `${m}:${s < 10 ? '0' : ''}${s}`,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addTrackToPlaylist(
  uid: string,
  playlistId: string,
  track: MusicTrack
): Promise<boolean> {
  const cleanUid = sanitizeId(uid, 128);
  const cleanPl = sanitizeId(playlistId, 128);
  const videoId = sanitizeId(track.videoId, 64);
  const trackPath = `users/${cleanUid}/playlists/${cleanPl}/tracks/${videoId}`;

  try {
    const plRef = doc(db, 'users', cleanUid, 'playlists', cleanPl);
    const trackRef = doc(db, 'users', cleanUid, 'playlists', cleanPl, 'tracks', videoId);
    const [plSnap, existingTrack] = await Promise.all([getDoc(plRef), getDoc(trackRef)]);
    if (!plSnap.exists() || existingTrack.exists()) return false;

    const currentCount = Number(plSnap.data().trackCount) || 0;
    const payload: Record<string, unknown> = {
      ownerId: cleanUid,
      videoId,
      title: clampText(track.title, 200, 'Untitled'),
      artist: clampText(track.artist, 150, 'YouTube Music'),
      durationSec:
        Number.isFinite(track.durationSec) && track.durationSec >= 0
          ? Math.min(86400, Math.round(track.durationSec))
          : 0,
      addedAt: serverTimestamp(),
    };
    const album = clampText(track.album, 150);
    const thumbnail = clampText(track.thumbnail, 500);
    if (album) payload.album = album;
    if (thumbnail) payload.thumbnail = thumbnail;

    const batch = writeBatch(db);
    batch.set(trackRef, payload);
    batch.update(plRef, {
      trackCount: currentCount + 1,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, trackPath);
  }
}

export async function removeTrackFromPlaylist(
  uid: string,
  playlistId: string,
  videoId: string
): Promise<void> {
  const cleanUid = sanitizeId(uid, 128);
  const cleanPl = sanitizeId(playlistId, 128);
  const cleanVid = sanitizeId(videoId, 64);
  const trackPath = `users/${cleanUid}/playlists/${cleanPl}/tracks/${cleanVid}`;

  try {
    const plRef = doc(db, 'users', cleanUid, 'playlists', cleanPl);
    const trackRef = doc(db, 'users', cleanUid, 'playlists', cleanPl, 'tracks', cleanVid);
    const plSnap = await getDoc(plRef);
    const currentCount = Number(plSnap.data()?.trackCount) || 0;

    const batch = writeBatch(db);
    batch.delete(trackRef);
    if (plSnap.exists() && currentCount > 0) {
      batch.update(plRef, {
        trackCount: currentCount - 1,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, trackPath);
  }
}
