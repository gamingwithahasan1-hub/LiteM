import { useState, useEffect, useRef, useCallback } from 'react';
import {
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
} from 'firebase/auth';
import { auth, googleProvider } from '../lib/firebase';
import {
  apiUrl,
  getAndroidBridge,
  getSavedServerUrl,
  isTauri,
  safeFetchJson,
} from '../lib/api';
import type { NativeAuthResult } from './AudioEngine';
import {
  X,
  ExternalLink,
  KeyRound,
  Loader2,
  CheckCircle2,
  AlertCircle,
  UserCheck,
  Copy,
  Check,
} from 'lucide-react';

interface DesktopAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

interface ExpressSessionData {
  sessionId: string;
  code: string;
  authUrl: string;
}

interface AuthPollPayload {
  status: string;
  idToken?: string | null;
  accessToken?: string | null;
  user?: { displayName?: string | null } | null;
}

function createDesktopSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `litem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function DesktopAuthModal({ isOpen, onClose, onSuccess }: DesktopAuthModalProps) {
  const androidBridge = getAndroidBridge();
  const isAndroidShell = Boolean(androidBridge);
  const customSavedServer = getSavedServerUrl();

  const [desktopBridgeReady, setDesktopBridgeReady] = useState(false);
  const [desktopSessionId, setDesktopSessionId] = useState<string>('');
  const [expressSession, setExpressSession] = useState<ExpressSessionData | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyDirect, setBusyDirect] = useState(false);
  const [waitingForBrowser, setWaitingForBrowser] = useState(false);
  const [statusText, setStatusText] = useState('Sign in to sync your library across devices');
  const [error, setError] = useState<string | null>(null);
  const [needsDomainSetup, setNeedsDomainSetup] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [successUser, setSuccessUser] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [verifyingCode, setVerifyingCode] = useState(false);
  const popupRef = useRef<Window | null>(null);
  const pollingTimerRef = useRef<number | null>(null);
  const completingRef = useRef(false);

  const cleanupPolling = useCallback(() => {
    if (pollingTimerRef.current !== null) {
      window.clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
  }, []);

  const completeAuthWithTokens = useCallback(
    async (
      idToken?: string | null,
      accessToken?: string | null,
      userDisplayName?: string | null
    ) => {
      if (completingRef.current) return;
      if (!idToken && !accessToken) {
        setError('Google sign-in did not return a valid token. Please try again.');
        return;
      }
      completingRef.current = true;
      cleanupPolling();
      setWaitingForBrowser(false);
      setNeedsDomainSetup(false);
      setStatusText('Connecting your Google account...');
      try {
        const credential = GoogleAuthProvider.credential(idToken || null, accessToken || null);
        const cred = await signInWithCredential(auth, credential);
        window.__litemPendingNativeAuth = null;
        setSuccessUser(cred.user.displayName || userDisplayName || cred.user.email || 'Google User');
        setStatusText('Successfully signed in!');
        if (popupRef.current && !popupRef.current.closed) {
          popupRef.current.close();
        }
        window.setTimeout(() => {
          onSuccess?.();
          onClose();
        }, 1000);
      } catch (err) {
        completingRef.current = false;
        console.error('Failed to sign in with credential:', err);
        setError(err instanceof Error ? err.message : 'Authentication could not be completed.');
      }
    },
    [cleanupPolling, onClose, onSuccess]
  );

  const launchCustomServerBrowserAuth = useCallback(() => {
    if (!customSavedServer) return;
    const authUrl = `${customSavedServer.replace(/\/+$/, '')}/desktop-login?android=1`;
    setWaitingForBrowser(true);
    setError(null);
    setStatusText('Finish Google Sign-In in Chrome — tap "Return to LiteM App" when done.');

    if (androidBridge?.openExternalUrl) {
      androidBridge.openExternalUrl(authUrl);
    } else {
      try {
        window.open(authUrl, '_blank', 'noopener,noreferrer');
      } catch {
        setError(`Open this URL in Chrome: ${authUrl}`);
      }
    }
  }, [androidBridge, customSavedServer]);

  const launchExternalBrowserBridge = useCallback(
    async (sid: string) => {
      const bridgeUrl = `${window.location.origin}/__litem/auth-bridge?session=${encodeURIComponent(sid)}`;
      setWaitingForBrowser(true);
      setError(null);
      setStatusText('Complete Google Sign-In in your browser — LiteM will connect automatically.');

      const { ok } = await safeFetchJson<{ ok?: boolean }>('/__litem/open-external', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: bridgeUrl }),
      });

      if (!ok) {
        try {
          window.open(bridgeUrl, '_blank', 'noopener,noreferrer');
        } catch {
          setError(`Open this link in your browser to sign in: ${bridgeUrl}`);
        }
      }
    },
    []
  );

  const openExpressRelayWindow = useCallback((url: string) => {
    const fullUrl = url.startsWith('http://') || url.startsWith('https://') ? url : apiUrl(url);
    const width = 520;
    const height = 680;
    const left = window.screenX + (window.outerWidth - width) / 2;
    const top = window.screenY + (window.outerHeight - height) / 2;
    const features = `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,location=no,status=no`;

    try {
      const popup = window.open(fullUrl, 'litem_google_auth', features);
      if (popup) {
        popupRef.current = popup;
        popup.focus();
      }
    } catch {
      // Popup window may be suppressed
    }
  }, []);

  const handleCopyDomain = async (domain: string) => {
    try {
      await navigator.clipboard.writeText(domain);
      setCopiedDomain(true);
      window.setTimeout(() => setCopiedDomain(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleDirectSignIn = async () => {
    setBusyDirect(true);
    setError(null);
    setNeedsDomainSetup(false);
    setStatusText('Opening Google Sign-In...');
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setSuccessUser(cred.user.displayName || cred.user.email || 'Google User');
      setStatusText('Successfully signed in!');
      window.setTimeout(() => {
        onSuccess?.();
        onClose();
      }, 900);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      const msg = err instanceof Error ? err.message : String(err);
      const lowerMsg = msg.toLowerCase();

      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setStatusText('Sign-in cancelled. Tap below to try again.');
      } else if (isAndroidShell) {
        if (code === 'auth/unauthorized-domain' || lowerMsg.includes('unauthorized-domain')) {
          setNeedsDomainSetup(true);
          setError(
            'Add appassets.androidplatform.net to Firebase Authentication → Settings → Authorized domains, then tap Sign in with Google again.'
          );
        } else if (code === 'auth/popup-blocked' || lowerMsg.includes('popup')) {
          setStatusText('Redirecting to Google Sign-In...');
          await signInWithRedirect(auth, googleProvider);
          return;
        } else {
          setError(msg || 'Google sign-in could not be completed.');
        }
      } else if (
        desktopBridgeReady &&
        desktopSessionId &&
        (code === 'auth/popup-blocked' ||
          code === 'auth/unauthorized-domain' ||
          code === 'auth/operation-not-supported-in-this-environment' ||
          lowerMsg.includes('disallowed_useragent') ||
          lowerMsg.includes('popup') ||
          lowerMsg.includes('unauthorized'))
      ) {
        await launchExternalBrowserBridge(desktopSessionId);
      } else if (desktopBridgeReady && desktopSessionId) {
        setError('In-app Google login was restricted by Windows WebView2. Opening your browser instead...');
        await launchExternalBrowserBridge(desktopSessionId);
      } else if (expressSession) {
        setStatusText('Use Browser Sign-In below to connect your Google account.');
        openExpressRelayWindow(expressSession.authUrl);
      } else {
        setError(msg || 'Google sign-in could not be completed.');
      }
    } finally {
      setBusyDirect(false);
    }
  };

  const initializeAuthFlow = useCallback(async () => {
    completingRef.current = false;
    setLoading(true);
    setError(null);
    setNeedsDomainSetup(false);
    setSuccessUser(null);
    setWaitingForBrowser(false);
    setExpressSession(null);
    cleanupPolling();

    // 0. Check if Android already returned a pending native auth payload
    const pending = window.__litemPendingNativeAuth;
    if (pending && (pending.idToken || pending.accessToken)) {
      setLoading(false);
      await completeAuthWithTokens(pending.idToken, pending.accessToken, pending.displayName);
      return;
    }

    // 0b. In Android APK shell, use native in-app WebView sign-in (no 403 ais-dev redirect)
    if (isAndroidShell) {
      setDesktopBridgeReady(false);
      setLoading(false);
      setStatusText('Tap Sign in with Google below (or continue without signing in)');
      return;
    }

    // 1. Check for built-in Rust localhost desktop auth bridge first
    const { ok: pingOk, data: pingData } = await safeFetchJson<{ ok?: boolean; desktop?: boolean }>(
      '/__litem/ping'
    );

    if (pingOk && pingData?.desktop) {
      const sid = createDesktopSessionId();
      setDesktopBridgeReady(true);
      setDesktopSessionId(sid);
      setLoading(false);
      setStatusText('Sign in directly in-app or with one click via your browser');

      pollingTimerRef.current = window.setInterval(async () => {
        const { ok: sOk, data: statusData } = await safeFetchJson<AuthPollPayload>(
          `/__litem/auth-status?session=${encodeURIComponent(sid)}`
        );
        if (sOk && statusData?.status === 'completed' && (statusData.idToken || statusData.accessToken)) {
          await completeAuthWithTokens(
            statusData.idToken,
            statusData.accessToken,
            statusData.user?.displayName
          );
        }
      }, 1200);
      return;
    }

    setDesktopBridgeReady(false);

    // 2. Skip Express relay if running standalone Tauri without an external backend configured
    const hasCustomBackend = Boolean(getSavedServerUrl() || import.meta.env.VITE_API_BASE_URL?.trim());
    if (isTauri() && !hasCustomBackend) {
      setLoading(false);
      setStatusText('Click below to sign in with your Google account');
      return;
    }

    // 3. Express backend relay fallback (for web dev / remote server)
    try {
      const { ok, data } = await safeFetchJson<ExpressSessionData>(apiUrl('/api/auth/desktop-session'), {
        method: 'POST',
      });
      if (ok && data && data.sessionId) {
        setExpressSession(data);
        setStatusText('Waiting for Google authorization...');
        setLoading(false);

        openExpressRelayWindow(data.authUrl);

        pollingTimerRef.current = window.setInterval(async () => {
          const { ok: sOk, data: statusData } = await safeFetchJson<AuthPollPayload>(
            apiUrl(`/api/auth/desktop-status?session=${encodeURIComponent(data.sessionId)}`)
          );
          if (sOk && statusData) {
            if (statusData.status === 'completed' && (statusData.idToken || statusData.accessToken)) {
              await completeAuthWithTokens(
                statusData.idToken,
                statusData.accessToken,
                statusData.user?.displayName
              );
            } else if (statusData.status === 'expired') {
              cleanupPolling();
              setError('Session expired. Please reopen sign-in to try again.');
            }
          }
        }, 1400);
        return;
      }
    } catch {
      // Ignore missing Express backend
    }

    setLoading(false);
    setStatusText('Ready for Google sign-in');
  }, [cleanupPolling, completeAuthWithTokens, isAndroidShell, openExpressRelayWindow]);

  useEffect(() => {
    if (!isOpen) return;

    const handleMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'LITEM_AUTH_SUCCESS') {
        const { idToken, accessToken, user } = event.data;
        if (idToken || accessToken) {
          void completeAuthWithTokens(idToken, accessToken, user?.displayName);
        }
      }
    };

    const handleNativeAuth = (event: Event) => {
      const detail = (event as CustomEvent<NativeAuthResult>).detail;
      if (detail && (detail.idToken || detail.accessToken)) {
        void completeAuthWithTokens(detail.idToken, detail.accessToken, detail.displayName);
      }
    };

    window.addEventListener('message', handleMessage);
    window.addEventListener('litem-native-auth', handleNativeAuth);
    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('litem-native-auth', handleNativeAuth);
    };
  }, [isOpen, completeAuthWithTokens]);

  useEffect(() => {
    if (isOpen) {
      void initializeAuthFlow();
    } else {
      cleanupPolling();
      setExpressSession(null);
      setDesktopSessionId('');
      setWaitingForBrowser(false);
      setNeedsDomainSetup(false);
      setError(null);
      setSuccessUser(null);
      setManualCode('');
    }
    return () => {
      cleanupPolling();
    };
  }, [isOpen, initializeAuthFlow, cleanupPolling]);

  const handleManualCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualCode.trim().replace(/\s+/g, '');
    if (!clean || clean.length < 6) {
      setError('Please enter a valid 6-digit sync code.');
      return;
    }
    setVerifyingCode(true);
    setError(null);
    try {
      const { ok, data } = await safeFetchJson<{
        ok?: boolean;
        idToken?: string;
        accessToken?: string;
        user?: { displayName?: string };
        error?: string;
      }>(apiUrl('/api/auth/desktop-verify-code'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: clean }),
      });
      if (!ok || !data || !data.ok || (!data.idToken && !data.accessToken)) {
        throw new Error(data?.error || 'Invalid or expired code. Please complete Google sign-in.');
      }
      await completeAuthWithTokens(data.idToken, data.accessToken, data.user?.displayName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifyingCode(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-fade-in">
      <div className="relative w-full max-w-md p-6 bg-[#14171E] border border-white/10 rounded-2xl shadow-2xl text-white">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/5 transition-colors"
          aria-label="Close"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <div className="flex items-center justify-center w-11 h-11 rounded-xl bg-gradient-to-tr from-rose-500 to-rose-600 shadow-lg shadow-rose-500/25">
            <svg className="w-6 h-6" viewBox="0 0 24 24">
              <path
                fill="#FFFFFF"
                d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 14.5v-9l6 4.5-6 4.5z"
              />
            </svg>
          </div>
          <div>
            <h2 className="text-lg font-bold text-white tracking-tight">LiteM Account</h2>
            <p className="text-xs text-zinc-400">Sync library, likes & playlists across your devices</p>
          </div>
        </div>

        {successUser ? (
          <div className="py-8 text-center space-y-3">
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <h3 className="text-base font-semibold text-white">Welcome, {successUser}!</h3>
            <p className="text-xs text-zinc-400">Your account is connected and synced.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {error && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-200 text-xs space-y-2">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                  <span>{error}</span>
                </div>
                {needsDomainSetup && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleCopyDomain('appassets.androidplatform.net')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-medium"
                    >
                      {copiedDomain ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedDomain ? 'Copied domain' : 'Copy appassets.androidplatform.net'}</span>
                    </button>
                    {androidBridge?.openExternalUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          androidBridge.openExternalUrl?.(
                            'https://console.firebase.google.com/project/kempt-grammar-x8gvj/authentication/settings'
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Open Firebase Settings</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="p-4 rounded-xl bg-zinc-900/60 border border-white/5 space-y-3">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span>{isAndroidShell ? 'Mobile Sign-In' : 'Desktop Sign-In'}</span>
                <span className="flex items-center gap-1.5 text-rose-400 font-medium">
                  {busyDirect || loading || waitingForBrowser ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {waitingForBrowser ? 'Waiting for Browser...' : 'Connecting...'}
                    </>
                  ) : (
                    <>
                      <span className="w-2 h-2 rounded-full bg-emerald-400" />
                      Ready
                    </>
                  )}
                </span>
              </div>
              <p className="text-xs text-zinc-300 font-medium">{statusText}</p>

              {/* Direct in-app Google Sign-In */}
              <button
                type="button"
                disabled={busyDirect || loading}
                onClick={handleDirectSignIn}
                className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 rounded-xl bg-white text-zinc-900 font-semibold text-xs hover:bg-zinc-100 disabled:opacity-60 transition shadow-md"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path
                    fill="#4285F4"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                  />
                </svg>
                Sign in with Google
              </button>

              {isAndroidShell && customSavedServer && (
                <button
                  type="button"
                  onClick={launchCustomServerBrowserAuth}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white font-medium text-[11px] transition"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-rose-400" />
                  Use Custom Server Browser
                </button>
              )}

              {desktopBridgeReady && desktopSessionId && (
                <button
                  type="button"
                  onClick={() => void launchExternalBrowserBridge(desktopSessionId)}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white font-medium text-[11px] transition"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-rose-400" />
                  Use System Browser (Auto-Syncs Back)
                </button>
              )}

              {!isAndroidShell && !desktopBridgeReady && expressSession && (
                <button
                  type="button"
                  onClick={() => openExpressRelayWindow(expressSession.authUrl)}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-zinc-800 text-zinc-300 hover:text-white font-medium text-[11px] transition"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Browser Relay Window
                </button>
              )}
            </div>

            {!isAndroidShell && !desktopBridgeReady && expressSession && (
              <form onSubmit={handleManualCodeSubmit} className="pt-2 border-t border-white/5 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span className="flex items-center gap-1">
                    <KeyRound className="w-3.5 h-3.5 text-zinc-500" />
                    Browser Sync Code
                  </span>
                  <span className="font-mono text-rose-400 font-bold tracking-wider">
                    {expressSession.code}
                  </span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={manualCode}
                    onChange={(e) => setManualCode(e.target.value)}
                    placeholder="Enter 6-digit sync code"
                    maxLength={6}
                    className="flex-1 bg-zinc-900 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder:text-zinc-600 focus:outline-none focus:border-rose-500 font-mono tracking-widest text-center"
                  />
                  <button
                    type="submit"
                    disabled={verifyingCode || manualCode.trim().length < 6}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white rounded-xl text-xs font-semibold transition"
                  >
                    {verifyingCode ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Connect'}
                  </button>
                </div>
              </form>
            )}

            {/* Offline / Guest Mode button */}
            <div className="pt-2 border-t border-white/5 flex flex-col gap-2">
              <button
                type="button"
                onClick={onClose}
                className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl bg-zinc-800/80 hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs font-medium transition"
              >
                <UserCheck className="w-3.5 h-3.5 text-rose-400" />
                Continue without signing in (Local playback & cache)
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
