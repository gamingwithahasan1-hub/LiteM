import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Innertube, Log, Parser } from 'youtubei.js';

dotenv.config();

// Suppress non-fatal upstream YouTube InnerTube UI schema drift warnings (e.g. DecoratedAvatarView vs AvatarView)
Log.setLevel(Log.Level.ERROR);
Parser.setParserErrorHandler((err) => {
  if (err.error_type === 'parse' && err.error instanceof Error) {
    // Only log unexpected runtime parse exceptions outside known UI node drift
    return;
  }
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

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

class BoundedTtlCache<T> {
  private readonly store = new Map<string, { value: T; expiresAt: number }>();
  private readonly maxEntries: number;

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  get(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
}

const apiCache = new BoundedTtlCache<unknown>(240);
const streamCache = new BoundedTtlCache<{ url: string; mimeType: string }>(60);
const coverSampleCache = new BoundedTtlCache<{ buf: Buffer; contentType: string }>(90);

export interface DesktopAuthSession {
  sessionId: string;
  code: string;
  idToken?: string;
  user?: {
    uid: string;
    email: string | null;
    displayName: string | null;
    photoURL: string | null;
  };
  status: 'pending' | 'completed' | 'expired';
  createdAt: number;
}

const desktopAuthSessions = new BoundedTtlCache<DesktopAuthSession>(300);
const desktopCodeToSession = new BoundedTtlCache<string>(300);

const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
let clientFirebaseConfig: Record<string, unknown> = {};
if (fs.existsSync(firebaseConfigPath)) {
  try {
    clientFirebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf-8'));
  } catch (e) {
    console.error('Failed reading firebase config:', e);
  }
}

let ytBrowseInstance: Promise<Innertube> | null = null;
let ytPlayerInstance: Promise<Innertube> | null = null;

function getBrowseClient(): Promise<Innertube> {
  if (!ytBrowseInstance) {
    ytBrowseInstance = Innertube.create({ retrieve_player: false }).catch((err) => {
      ytBrowseInstance = null;
      throw err;
    });
  }
  return ytBrowseInstance;
}

function getPlayerClient(): Promise<Innertube> {
  if (!ytPlayerInstance) {
    ytPlayerInstance = Innertube.create({ retrieve_player: true }).catch((err) => {
      ytPlayerInstance = null;
      throw err;
    });
  }
  return ytPlayerInstance;
}

function normalizeThumb(rawUrl: string | undefined): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const cleaned = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
  if (!cleaned.startsWith('https://')) return '';
  if (cleaned.includes('yt3.googleusercontent.com') || cleaned.includes('lh3.googleusercontent.com')) {
    return cleaned.replace(/=w\d+-h\d+[^&?]*/i, '=w320-h320-l90-rj');
  }
  return cleaned;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function parseDurationText(text: string | undefined): number {
  if (!text) return 0;
  const parts = text.trim().split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeMusicItem(item: any): MusicTrack | null {
  if (!item || typeof item !== 'object') return null;
  const videoId = String(item.id || item.video_id || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,32}$/.test(videoId)) return null;

  const title =
    typeof item.title === 'string'
      ? item.title
      : item.title?.text ||
        (typeof item.title?.toString === 'function' && item.title.toString() !== '[object Object]'
          ? item.title.toString()
          : '') ||
        item.flex_columns?.[0]?.title?.text ||
        'Untitled Track';

  let artist = '';
  if (Array.isArray(item.artists) && item.artists.length > 0) {
    artist = item.artists
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((a: any) => a?.name)
      .filter(Boolean)
      .join(', ');
  } else if (typeof item.author === 'string') {
    artist = item.author;
  } else if (item.author?.name) {
    artist = item.author.name;
  } else if (item.flex_columns?.[1]?.title?.text) {
    artist = String(item.flex_columns[1].title.text).split('•')[0].trim();
  }
  if (!artist) artist = 'YouTube Music';

  const album =
    typeof item.album === 'string'
      ? item.album
      : item.album?.name || item.flex_columns?.[2]?.title?.text || '';

  const thumbArray =
    item.thumbnails ||
    item.thumbnail?.contents ||
    (Array.isArray(item.thumbnail) ? item.thumbnail : []);
  const bestThumb =
    Array.isArray(thumbArray) && thumbArray.length > 0
      ? thumbArray[0]?.url
      : '';

  const durationSec = Number(item.duration?.seconds) || parseDurationText(item.duration?.text);
  const durationText = item.duration?.text || formatDuration(durationSec);

  return {
    videoId,
    title: String(title).slice(0, 180),
    artist: String(artist).slice(0, 120),
    album: String(album || '').slice(0, 120),
    thumbnail: normalizeThumb(bestThumb),
    durationSec: Number.isFinite(durationSec) && durationSec >= 0 ? durationSec : 0,
    durationText,
  };
}

function isValidVideoId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{4,32}$/.test(id);
}

const UNOFFICIAL_VERSION_HINT =
  /\b(slowed|reverb|cover|remix|sped\s*up|speed\s*up|nightcore|acoustic|live|edit|mashup|instrumental|karaoke|lofi|lo-fi|unplugged|8d|version|unofficial|reprise|pitched)\b/i;

function dedupeTracks(groups: MusicTrack[][], maxTotal = 36): MusicTrack[] {
  const seen = new Set<string>();
  const out: MusicTrack[] = [];
  for (const group of groups) {
    for (const track of group) {
      if (!seen.has(track.videoId)) {
        seen.add(track.videoId);
        out.push(track);
        if (out.length >= maxTotal) return out;
      }
    }
  }
  return out;
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (
      origin &&
      (origin === 'https://appassets.androidplatform.net' ||
        origin === 'http://tauri.localhost' ||
        origin === 'https://tauri.localhost' ||
        origin === 'tauri://localhost' ||
        origin.startsWith('tauri://') ||
        origin === 'http://localhost' ||
        origin === 'https://localhost' ||
        origin === 'capacitor://localhost' ||
        origin.startsWith('http://localhost:') ||
        origin.startsWith('https://localhost:') ||
        origin.startsWith('http://127.0.0.1:'))
    ) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Desktop Auth Relay Endpoints
  app.post('/api/auth/desktop-session', (_req, res) => {
    const sessionId = `litem_ds_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const session: DesktopAuthSession = {
      sessionId,
      code,
      status: 'pending',
      createdAt: Date.now(),
    };
    desktopAuthSessions.set(sessionId, session, 10 * 60 * 1000);
    desktopCodeToSession.set(code, sessionId, 10 * 60 * 1000);
    return res.json({
      sessionId,
      code,
      authUrl: `/desktop-login?session=${sessionId}`,
    });
  });

  app.get('/api/auth/desktop-status', (req, res) => {
    const sessionId = typeof req.query.session === 'string' ? req.query.session : '';
    if (!sessionId) {
      return res.status(400).json({ error: 'Missing session' });
    }
    const session = desktopAuthSessions.get(sessionId);
    if (!session) {
      return res.json({ status: 'expired' });
    }
    if (session.status === 'completed' && session.idToken) {
      return res.json({
        status: 'completed',
        idToken: session.idToken,
        user: session.user,
      });
    }
    return res.json({ status: 'pending' });
  });

  app.post('/api/auth/desktop-complete', (req, res) => {
    const { sessionId, idToken, user } = req.body || {};
    if (!sessionId || !idToken) {
      return res.status(400).json({ error: 'Missing sessionId or idToken' });
    }
    const session = desktopAuthSessions.get(sessionId);
    if (!session) {
      return res.status(404).json({ error: 'Session not found or expired' });
    }
    session.status = 'completed';
    session.idToken = idToken;
    session.user = user;
    desktopAuthSessions.set(sessionId, session, 10 * 60 * 1000);
    return res.json({ ok: true });
  });

  app.post('/api/auth/desktop-verify-code', (req, res) => {
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim().replace(/\s+/g, '') : '';
    if (!rawCode) {
      return res.status(400).json({ error: 'Please enter a 6-digit sync code' });
    }
    const sessionId = desktopCodeToSession.get(rawCode);
    if (!sessionId) {
      return res.status(404).json({ error: 'Invalid or expired sync code' });
    }
    const session = desktopAuthSessions.get(sessionId);
    if (!session || session.status !== 'completed' || !session.idToken) {
      return res.status(400).json({ error: 'Sign-in not yet completed for this code' });
    }
    return res.json({
      ok: true,
      idToken: session.idToken,
      user: session.user,
    });
  });

  app.get('/desktop-login', (req, res) => {
    const sessionId = typeof req.query.session === 'string' ? req.query.session : '';
    const rawCallback = typeof req.query.callback === 'string' ? req.query.callback.trim() : '';
    const safeCallback = /^http:\/\/localhost:\d{2,5}\/__litem\/auth-complete$/.test(rawCallback)
      ? rawCallback
      : '';
    const session = sessionId ? desktopAuthSessions.get(sessionId) : null;
    const syncCode = session ? session.code : '';

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LiteM — Google Desktop Sign-In</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #0B0D10;
      color: #F4F5F7;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
    }
    .card {
      background: #14171D;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 1.25rem;
      max-width: 440px;
      width: 100%;
      padding: 2.25rem;
      text-align: center;
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.5);
    }
    .logo {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 56px;
      height: 56px;
      border-radius: 14px;
      background: linear-gradient(135deg, #F43F5E, #E11D48);
      color: #fff;
      margin-bottom: 1.25rem;
      box-shadow: 0 8px 24px rgba(244, 63, 94, 0.35);
    }
    .logo svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 2.2; }
    h1 { font-size: 1.45rem; font-weight: 700; margin-bottom: 0.5rem; letter-spacing: -0.02em; }
    p.sub { font-size: 0.925rem; color: #94A3B8; margin-bottom: 1.75rem; line-height: 1.5; }
    .btn-google {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.75rem;
      width: 100%;
      padding: 0.875rem 1.25rem;
      background: #FFFFFF;
      color: #0F172A;
      font-size: 0.95rem;
      font-weight: 600;
      border-radius: 0.75rem;
      border: none;
      cursor: pointer;
      transition: all 0.15s ease;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.2);
    }
    .btn-google:hover:not(:disabled) {
      background: #F1F5F9;
      transform: translateY(-1px);
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
    }
    .btn-google:disabled { opacity: 0.65; cursor: not-allowed; }
    .status-box {
      margin-top: 1.25rem;
      font-size: 0.875rem;
      color: #CBD5E1;
      min-height: 24px;
    }
    .code-box {
      margin-top: 1.5rem;
      padding: 0.85rem;
      border-radius: 0.75rem;
      background: rgba(255, 255, 255, 0.04);
      border: 1px dashed rgba(255, 255, 255, 0.12);
    }
    .code-label { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.08em; color: #64748B; margin-bottom: 0.25rem; }
    .code-val { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 1.4rem; font-weight: 700; letter-spacing: 0.2em; color: #F43F5E; }
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">
      <svg viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3"/></svg>
    </div>
    <h1>LiteM Desktop Sign-In</h1>
    <p class="sub">Sign in with your Google account to sync your playlists and liked music to your Windows desktop app.</p>
    
    <button id="signin-btn" class="btn-google">
      <svg width="20" height="20" viewBox="0 0 24 24">
        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
      </svg>
      Sign in with Google
    </button>

    <div id="status" class="status-box">Click the button above to authorize with Google</div>

    ${syncCode ? `
    <div class="code-box">
      <div class="code-label">Backup Sync Code</div>
      <div class="code-val">${syncCode}</div>
    </div>
    ` : ''}
  </div>

  <script type="module">
    import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
    import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';

    const config = ${JSON.stringify(clientFirebaseConfig)};
    const desktopCallback = ${JSON.stringify(safeCallback)};
    const app = initializeApp(config);
    const auth = getAuth(app);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    const searchParams = new URLSearchParams(window.location.search);
    const session = searchParams.get('session') || '';
    const isAndroid = searchParams.get('android') === '1';
    const btn = document.getElementById('signin-btn');
    const statusEl = document.getElementById('status');

    async function completeSession(result) {
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const idToken = credential?.idToken || null;
      const accessToken = credential?.accessToken || null;
      const user = result.user;
      const payload = {
        sessionId: session,
        idToken,
        accessToken,
        user: {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName,
          photoURL: user.photoURL
        }
      };

      if (isAndroid) {
        const deepLink =
          'litem://auth?idToken=' + encodeURIComponent(idToken || '') +
          '&accessToken=' + encodeURIComponent(accessToken || '') +
          '&name=' + encodeURIComponent(user?.displayName || user?.email || '');
        btn.style.display = 'none';
        statusEl.innerHTML =
          '<div style="margin-top:12px;">' +
          '<div style="color:#10B981;font-weight:700;margin-bottom:10px;">✓ Google Sign-In complete!</div>' +
          '<a href="' + deepLink + '" style="display:block;width:100%;padding:12px 16px;border-radius:12px;background:#10B981;color:#fff;font-weight:700;text-decoration:none;font-size:15px;">Return to LiteM App</a>' +
          '</div>';
        setTimeout(() => {
          window.location.href = deepLink;
        }, 180);
        return;
      }

      statusEl.textContent = 'Sending authorization to LiteM...';
      if (desktopCallback && session) {
        try {
          await fetch(desktopCallback, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
        } catch (e) {
          // Ignore local relay fetch failure and try Express / postMessage
        }
      }

      if (session && idToken) {
        try {
          await fetch('/api/auth/desktop-complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
        } catch (e) {
          // Ignore if Express session not initialized
        }
      }

      if (window.opener) {
        try {
          window.opener.postMessage({
            type: 'LITEM_AUTH_SUCCESS',
            ...payload
          }, '*');
        } catch (e) {
          // postMessage fallback ignored
        }
      }

      statusEl.innerHTML = '<span style="color:#10B981;font-weight:600;">✓ Connected!</span> LiteM is now signed in. You can close this tab.';
      setTimeout(() => {
        try { window.close(); } catch {}
      }, 1600);
    }

    async function handleLogin() {
      try {
        btn.disabled = true;
        statusEl.textContent = 'Connecting to Google...';
        const result = await signInWithPopup(auth, provider);
        await completeSession(result);
      } catch (err) {
        console.error(err);
        if (err?.code === 'auth/popup-blocked') {
          statusEl.textContent = 'Redirecting to Google...';
          await signInWithRedirect(auth, provider);
          return;
        }
        btn.disabled = false;
        statusEl.innerHTML = '<span style="color:#EF4444;">' + (err.message || 'Sign in failed') + '</span>';
      }
    }

    btn.addEventListener('click', handleLogin);

    // Auto-check redirect return
    getRedirectResult(auth).then(async (result) => {
      if (result) {
        await completeSession(result);
      }
    }).catch((e) => console.error(e));
  </script>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(html);
  });

  app.get('/api/music/home', async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1';
      if (!forceRefresh) {
        const cached = apiCache.get('home_feed') as HomeSection[] | null;
        if (cached) {
          return res.json({ sections: cached, cached: true });
        }
      }

      const yt = await getBrowseClient();
      const feed = await yt.music.getHomeFeed();
      const sections: HomeSection[] = [];

      for (const sec of feed.sections || []) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rawSec = sec as any;
        const secTitle = rawSec.header?.title?.text || 'Quick Picks';
        const contents = Array.isArray(rawSec.contents) ? rawSec.contents : [];
        const tracks: MusicTrack[] = [];
        for (const item of contents) {
          const parsed = normalizeMusicItem(item);
          if (parsed) tracks.push(parsed);
          if (tracks.length >= 16) break;
        }
        if (tracks.length > 0) {
          sections.push({ title: String(secTitle).slice(0, 80), tracks });
        }
        if (sections.length >= 4) break;
      }

      if (sections.length === 0) {
        const fallback = await yt.music.search('top hits', { type: 'song' });
        const tracks = (fallback.songs?.contents || [])
          .map(normalizeMusicItem)
          .filter((t): t is MusicTrack => t !== null)
          .slice(0, 16);
        if (tracks.length > 0) {
          sections.push({ title: 'Quick Picks', tracks });
        }
      }

      apiCache.set('home_feed', sections, 15 * 60 * 1000);
      return res.json({ sections, cached: false });
    } catch (error) {
      console.error('Home feed error:', error instanceof Error ? error.message : error);
      return res.status(502).json({ error: 'Unable to load music feed right now.' });
    }
  });

  app.get('/api/music/search', async (req, res) => {
    try {
      const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!rawQ || rawQ.length > 120) {
        return res.status(400).json({ error: 'Invalid search query.' });
      }

      const rawFilter = typeof req.query.filter === 'string' ? req.query.filter : 'all';
      const filter = rawFilter === 'song' || rawFilter === 'video' ? rawFilter : 'all';

      const cacheKey = `search:${filter}:${rawQ.toLowerCase()}`;
      const cached = apiCache.get(cacheKey) as MusicTrack[] | null;
      if (cached) {
        return res.json({ tracks: cached, cached: true });
      }

      const yt = await getBrowseClient();
      let tracks: MusicTrack[] = [];

      if (filter === 'song') {
        const songRes = await yt.music.search(rawQ, { type: 'song' }).catch(() => null);
        tracks = dedupeTracks([
          (songRes?.songs?.contents || [])
            .map(normalizeMusicItem)
            .filter((t): t is MusicTrack => t !== null),
        ], 30);
      } else if (filter === 'video') {
        const [ytmVidRes, ytVidRes] = await Promise.all([
          yt.music.search(rawQ, { type: 'video' }).catch(() => null),
          yt.search(rawQ, { type: 'video' }).catch(() => null),
        ]);
        const ytmVideos = (ytmVidRes?.videos?.contents || [])
          .map(normalizeMusicItem)
          .filter((t): t is MusicTrack => t !== null);
        const ytVideos = (ytVidRes?.videos || [])
          .map(normalizeMusicItem)
          .filter((t): t is MusicTrack => t !== null);
        tracks = dedupeTracks([ytmVideos, ytVideos], 36);
      } else {
        const [songRes, ytmVidRes, ytVidRes] = await Promise.all([
          yt.music.search(rawQ, { type: 'song' }).catch(() => null),
          yt.music.search(rawQ, { type: 'video' }).catch(() => null),
          yt.search(rawQ, { type: 'video' }).catch(() => null),
        ]);

        const songs = (songRes?.songs?.contents || [])
          .map(normalizeMusicItem)
          .filter((t): t is MusicTrack => t !== null);
        const ytmVideos = (ytmVidRes?.videos?.contents || [])
          .map(normalizeMusicItem)
          .filter((t): t is MusicTrack => t !== null);
        const ytVideos = (ytVidRes?.videos || [])
          .map(normalizeMusicItem)
          .filter((t): t is MusicTrack => t !== null);

        if (UNOFFICIAL_VERSION_HINT.test(rawQ)) {
          tracks = dedupeTracks([ytmVideos, ytVideos, songs], 36);
        } else {
          tracks = dedupeTracks(
            [songs.slice(0, 8), ytmVideos.slice(0, 10), songs.slice(8), ytmVideos.slice(10), ytVideos],
            36
          );
        }
      }

      apiCache.set(cacheKey, tracks, 10 * 60 * 1000);
      return res.json({ tracks, cached: false });
    } catch (error) {
      console.error('Search error:', error instanceof Error ? error.message : error);
      return res.status(502).json({ error: 'Music search failed. Please retry.' });
    }
  });

  app.get('/api/music/upnext/:videoId', async (req, res) => {
    try {
      const { videoId } = req.params;
      if (!isValidVideoId(videoId)) {
        return res.status(400).json({ error: 'Invalid track ID.' });
      }

      const cacheKey = `upnext:${videoId}`;
      const cached = apiCache.get(cacheKey) as MusicTrack[] | null;
      if (cached) {
        return res.json({ tracks: cached, cached: true });
      }

      const yt = await getBrowseClient();
      const upNext = await yt.music.getUpNext(videoId, true);
      const tracks = (upNext.contents || [])
        .map(normalizeMusicItem)
        .filter((t): t is MusicTrack => t !== null && t.videoId !== videoId)
        .slice(0, 25);

      apiCache.set(cacheKey, tracks, 20 * 60 * 1000);
      return res.json({ tracks, cached: false });
    } catch (error) {
      console.error('UpNext error:', error instanceof Error ? error.message : error);
      return res.status(502).json({ error: 'Unable to load radio queue.' });
    }
  });

  app.post('/api/music/auto-queue', async (req, res) => {
    try {
      const rawSeeds = Array.isArray(req.body?.seedVideoIds) ? req.body.seedVideoIds : [];
      const rawArtists = Array.isArray(req.body?.topArtists) ? req.body.topArtists : [];
      const rawExclude = Array.isArray(req.body?.excludeIds) ? req.body.excludeIds : [];
      const rawSkipArtists = Array.isArray(req.body?.skipArtists) ? req.body.skipArtists : [];

      const seedIds: string[] = Array.from(
        new Set(
          rawSeeds
            .filter((id: unknown): id is string => typeof id === 'string' && isValidVideoId(id))
            .slice(0, 3)
        )
      );

      const topArtists: string[] = rawArtists
        .filter((a: unknown): a is string => typeof a === 'string')
        .map((a: string) => a.trim().toLowerCase().slice(0, 80))
        .filter((a: string) => a.length > 0)
        .slice(0, 6);

      const skipArtists: string[] = rawSkipArtists
        .filter((a: unknown): a is string => typeof a === 'string')
        .map((a: string) => a.trim().toLowerCase().slice(0, 80))
        .filter((a: string) => a.length > 0)
        .slice(0, 12);

      const excludeSet = new Set<string>(
        rawExclude
          .filter((id: unknown): id is string => typeof id === 'string' && isValidVideoId(id))
          .slice(0, 100)
      );

      if (seedIds.length === 0 && topArtists.length === 0) {
        return res.json({ tracks: [] });
      }

      const poolKey = `autoq:${seedIds.join(',')}|${topArtists.slice(0, 3).join(',')}`;
      let pool = apiCache.get(poolKey) as Array<{ track: MusicTrack; baseScore: number }> | null;

      if (!pool) {
        const yt = await getBrowseClient();
        const candidateMap = new Map<string, { track: MusicTrack; baseScore: number; hits: number }>();

        const addCandidate = (track: MusicTrack, weight: number) => {
          const existing = candidateMap.get(track.videoId);
          if (existing) {
            existing.hits += 1;
            existing.baseScore += weight + 22; // Cross-seed co-occurrence bonus
          } else {
            candidateMap.set(track.videoId, { track, baseScore: weight, hits: 1 });
          }
        };

        const upNextPromises = seedIds.map((sid, seedIdx) =>
          yt.music
            .getUpNext(sid, true)
            .then((resUp) => ({ sid, seedIdx, items: resUp.contents || [] }))
            .catch(() => ({ sid, seedIdx, items: [] }))
        );

        const artistSearchPromise =
          topArtists.length > 0 && seedIds.length < 2
            ? yt.music.search(`${topArtists[0]}`, { type: 'song' }).catch(() => null)
            : Promise.resolve(null);

        const [upNextResults, artistSearchRes] = await Promise.all([
          Promise.all(upNextPromises),
          artistSearchPromise,
        ]);

        for (const group of upNextResults) {
          const parsed = group.items
            .map(normalizeMusicItem)
            .filter((t): t is MusicTrack => t !== null && t.videoId !== group.sid);

          // Primary seed (active song) gets highest relevance weight, user history seeds bridge taste
          const seedMultiplier = group.seedIdx === 0 ? 1.2 : 0.95;
          parsed.forEach((track, idx) => {
            const rankScore = Math.max(5, 45 - idx) * seedMultiplier;
            // Slight boost for normal song durations (45s - 12min)
            const durBonus =
              track.durationSec >= 45 && track.durationSec <= 720 ? 8 : 0;
            addCandidate(track, rankScore + durBonus);
          });
        }

        if (artistSearchRes?.songs?.contents) {
          const artistTracks = artistSearchRes.songs.contents
            .map(normalizeMusicItem)
            .filter((t): t is MusicTrack => t !== null)
            .slice(0, 12);
          artistTracks.forEach((track, idx) => {
            addCandidate(track, Math.max(8, 30 - idx * 2));
          });
        }

        pool = Array.from(candidateMap.values()).map(({ track, baseScore }) => ({
          track,
          baseScore,
        }));
        apiCache.set(poolKey, pool, 15 * 60 * 1000);
      }

      const ranked = pool
        .filter(({ track }) => !excludeSet.has(track.videoId))
        .map(({ track, baseScore }) => {
          const artistLower = track.artist.toLowerCase();
          let score = baseScore;
          if (topArtists.some((a) => artistLower.includes(a))) {
            score += 18;
          }
          if (skipArtists.some((a) => artistLower.includes(a))) {
            score -= 45;
          }
          return { track, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 30)
        .map((entry) => entry.track);

      return res.json({ tracks: ranked });
    } catch (error) {
      console.error('Auto-queue error:', error instanceof Error ? error.message : error);
      return res.json({ tracks: [] });
    }
  });

  app.get('/api/music/lyrics/:videoId', async (req, res) => {
    try {
      const { videoId } = req.params;
      if (!isValidVideoId(videoId)) {
        return res.status(400).json({ error: 'Invalid track ID.' });
      }

      const cacheKey = `lyrics:${videoId}`;
      const cached = apiCache.get(cacheKey) as { lyrics: string | null; source: string | null } | null;
      if (cached) {
        return res.json(cached);
      }

      const yt = await getBrowseClient();
      const lyricsData = await yt.music.getLyrics(videoId).catch(() => null);
      const payload = {
        lyrics: lyricsData?.description?.text || null,
        source: lyricsData?.footer?.text || null,
      };
      apiCache.set(cacheKey, payload, 24 * 60 * 60 * 1000);
      return res.json(payload);
    } catch {
      return res.json({ lyrics: null, source: null });
    }
  });

  app.post('/api/music/personalized', async (req, res) => {
    try {
      const rawArtists = Array.isArray(req.body?.topArtists) ? req.body.topArtists : [];
      const rawExclude = Array.isArray(req.body?.excludeIds) ? req.body.excludeIds : [];

      const artists: string[] = rawArtists
        .filter((a: unknown): a is string => typeof a === 'string')
        .map((a: string) => a.trim().slice(0, 80))
        .filter((a: string) => a.length > 0)
        .slice(0, 4);

      const excludeSet = new Set(
        rawExclude
          .filter((id: unknown): id is string => typeof id === 'string' && isValidVideoId(id))
          .slice(0, 60)
      );

      if (artists.length === 0) {
        return res.json({ tracks: [] });
      }

      const cacheKey = `pers:${artists.map((a: string) => a.toLowerCase()).join('|')}`;
      const cached = apiCache.get(cacheKey) as MusicTrack[] | null;
      if (cached) {
        return res.json({
          tracks: cached.filter((t) => !excludeSet.has(t.videoId)).slice(0, 12),
          cached: true,
        });
      }

      const yt = await getBrowseClient();
      const results = await Promise.all(
        artists.slice(0, 3).map((artist: string) =>
          yt.music.search(`${artist} songs`, { type: 'song' }).catch(() => null)
        )
      );

      const seen = new Set<string>();
      const merged: MusicTrack[] = [];
      for (const resItem of results) {
        const list = resItem?.songs?.contents || [];
        for (const item of list.slice(0, 8)) {
          const parsed = normalizeMusicItem(item);
          if (parsed && !seen.has(parsed.videoId)) {
            seen.add(parsed.videoId);
            merged.push(parsed);
          }
        }
      }

      apiCache.set(cacheKey, merged, 15 * 60 * 1000);
      return res.json({
        tracks: merged.filter((t) => !excludeSet.has(t.videoId)).slice(0, 12),
        cached: false,
      });
    } catch (error) {
      console.error('Personalized error:', error instanceof Error ? error.message : error);
      return res.json({ tracks: [] });
    }
  });

  app.get('/api/music/stream/:videoId', async (req, res) => {
    try {
      const { videoId } = req.params;
      if (!isValidVideoId(videoId)) {
        return res.status(400).json({ error: 'Invalid track ID.' });
      }

      const quality = req.query.quality === 'eco' ? 'lowest' : 'best';
      const cacheKey = `stream:${videoId}:${quality}`;
      const cached = streamCache.get(cacheKey);
      if (cached) {
        return res.json({
          mode: 'audio',
          audioUrl: `/api/music/proxy-audio/${videoId}?q=${quality}`,
          mimeType: cached.mimeType,
        });
      }

      const yt = await getPlayerClient();
      const clients = ['ANDROID_VR', 'IOS', 'ANDROID', 'TV_EMBEDDED', 'WEB'] as const;
      for (const client of clients) {
        try {
          const info = await yt.getBasicInfo(videoId, { client });
          const format = info.chooseFormat({
            type: 'audio',
            quality: quality === 'lowest' ? 'lowestaudio' : 'bestaudio',
          });
          const url = await format?.decipher(yt.session.player);
          if (typeof url === 'string' && url.startsWith('https://')) {
            const parsedUrl = new URL(url);
            if (parsedUrl.hostname.endsWith('.googlevideo.com')) {
              streamCache.set(
                cacheKey,
                { url, mimeType: format.mime_type || 'audio/mp4' },
                30 * 60 * 1000
              );
              return res.json({
                mode: 'audio',
                audioUrl: `/api/music/proxy-audio/${videoId}?q=${quality}`,
                mimeType: format.mime_type || 'audio/mp4',
              });
            }
          }
        } catch {
          // Try next client cleanly
        }
      }

      return res.json({ mode: 'embed', videoId });
    } catch {
      return res.json({ mode: 'embed', videoId: req.params.videoId });
    }
  });

  app.get('/api/music/proxy-audio/:videoId', async (req, res) => {
    try {
      const { videoId } = req.params;
      if (!isValidVideoId(videoId)) {
        return res.status(400).end();
      }
      const quality = req.query.q === 'lowest' ? 'lowest' : 'best';
      const cached = streamCache.get(`stream:${videoId}:${quality}`);
      if (!cached) {
        return res.status(404).json({ error: 'Stream expired' });
      }

      const targetUrl = new URL(cached.url);
      if (!targetUrl.hostname.endsWith('.googlevideo.com') || targetUrl.protocol !== 'https:') {
        return res.status(403).end();
      }

      const headers: Record<string, string> = {};
      if (typeof req.headers.range === 'string') {
        headers.Range = req.headers.range;
      }

      const upstream = await fetch(targetUrl.toString(), { headers });
      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).end();
      }

      res.status(upstream.status);
      const passHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
      for (const h of passHeaders) {
        const val = upstream.headers.get(h);
        if (val) res.setHeader(h, val);
      }

      if (!upstream.body) return res.end();
      const reader = upstream.body.getReader();
      req.on('close', () => {
        reader.cancel().catch(() => {});
      });
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(value);
      }
      return res.end();
    } catch {
      return res.status(502).end();
    }
  });

  // Ultra-tiny (~2-4 KB) same-origin thumbnail proxy for canvas cover-color extraction
  app.get('/api/music/cover-sample', async (req, res) => {
    try {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      const rawVideoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';

      let targetStr = '';
      if (rawUrl) {
        let parsed: URL;
        try {
          parsed = new URL(rawUrl);
        } catch {
          return res.status(400).end();
        }
        const allowedHosts = new Set([
          'lh3.googleusercontent.com',
          'yt3.googleusercontent.com',
          'i.ytimg.com',
          'i9.ytimg.com',
        ]);
        if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname)) {
          return res.status(403).end();
        }
        if (
          parsed.hostname === 'lh3.googleusercontent.com' ||
          parsed.hostname === 'yt3.googleusercontent.com'
        ) {
          targetStr = parsed
            .toString()
            .replace(/=w\d+-h\d+[^&?]*/i, '=w48-h48-l80-rj');
        } else {
          targetStr = parsed
            .toString()
            .replace(/\/(maxresdefault|sddefault|hqdefault|mqdefault)\.jpg/i, '/default.jpg');
        }
      } else if (isValidVideoId(rawVideoId)) {
        targetStr = `https://i.ytimg.com/vi/${rawVideoId}/default.jpg`;
      } else {
        return res.status(400).end();
      }

      const cached = coverSampleCache.get(targetStr);
      if (cached) {
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.send(cached.buf);
      }

      const upstream = await fetch(targetStr);
      if (!upstream.ok) {
        return res.status(upstream.status).end();
      }
      const contentType = upstream.headers.get('content-type') || 'image/jpeg';
      if (!contentType.startsWith('image/')) {
        return res.status(415).end();
      }
      const arrBuf = await upstream.arrayBuffer();
      if (arrBuf.byteLength > 131072) {
        return res.status(413).end();
      }
      const buf = Buffer.from(arrBuf);
      coverSampleCache.set(targetStr, { buf, contentType }, 30 * 60 * 1000);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buf);
    } catch {
      return res.status(502).end();
    }
  });

  if (IS_PROD && fs.existsSync(path.resolve(__dirname, 'dist'))) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '7d' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LiteM server listening on http://0.0.0.0:${PORT}`);
  });
}

createServer();
