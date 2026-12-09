import { Check, Copy, Smartphone, X } from 'lucide-react';
import { useState } from 'react';
import {
  DEFAULT_ANDROID_SERVER_URL,
  getApiBaseUrl,
  getSavedServerUrl,
  setSavedServerUrl,
} from '../lib/api';

interface AndroidApkModalProps {
  open: boolean;
  onClose: () => void;
}

export function AndroidApkModal({ open, onClose }: AndroidApkModalProps) {
  const [copied, setCopied] = useState(false);
  const [serverInput, setServerInput] = useState(
    () => getSavedServerUrl() || getApiBaseUrl() || DEFAULT_ANDROID_SERVER_URL
  );
  const [serverMsg, setServerMsg] = useState<string | null>(null);

  if (!open) return null;

  const buildCmd = 'build-android.bat';

  const copyCmd = async () => {
    try {
      await navigator.clipboard.writeText(buildCmd);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSaveServer = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const saved = setSavedServerUrl(serverInput);
      setServerMsg(
        saved ? `Backend URL saved: ${saved}` : 'Reset to default backend URL.'
      );
      window.setTimeout(() => setServerMsg(null), 2600);
    } catch (err) {
      setServerMsg(err instanceof Error ? err.message : 'Enter a valid https:// URL.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="android-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#12151A] p-6 space-y-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-emerald-500/10 text-emerald-500 flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h2 id="android-modal-title" className="font-display text-lg font-semibold">
                LiteM Android APK (512MB RAM / 1GB Go)
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Native Foreground Audio Service · Screen-off playback · Minimal footprint
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-2 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-sm text-neutral-600 dark:text-neutral-300 leading-relaxed">
          <p>
            The <code className="font-mono-num text-xs">android/</code> directory contains an
            ultra-lightweight Kotlin wrapper with <strong>zero heavy frameworks</strong> (minSdk
            23 / Android 6.0+, R8 minified). Direct audio streams hand off to a native{' '}
            <strong>Foreground MediaPlaybackService</strong> with a{' '}
            <code className="font-mono-num text-xs">PARTIAL_WAKE_LOCK</code> and lock-screen media
            notification—keeping RAM, CPU, and GPU near zero even with the screen closed.
          </p>
          <ol className="list-decimal list-inside space-y-1.5 text-xs text-neutral-500 dark:text-neutral-400">
            <li>
              Install <strong>Android Studio</strong> (or Android SDK + JDK 17) on your PC.
            </li>
            <li>
              Run <code className="font-mono-num">build-android.bat</code> in the project root to
              bundle the web assets into <code className="font-mono-num">android/app/src/main/assets/www/</code>.
            </li>
            <li>
              Open <code className="font-mono-num">android/</code> in Android Studio and select{' '}
              <strong>Build &gt; Build Bundle(s) / APK(s) &gt; Build APK(s)</strong> (or{' '}
              <strong>Generate Signed APK</strong> for release shrink mode).
            </li>
            <li>
              Copy the <code className="font-mono-num">.apk</code> to your Android phone and install
              it.
            </li>
          </ol>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-lg border border-black/10 dark:border-white/10 bg-neutral-50 dark:bg-[#0B0D10] px-3.5 py-2.5">
          <code className="font-mono-num text-xs text-neutral-800 dark:text-neutral-200 truncate">
            {buildCmd}
          </code>
          <button
            type="button"
            onClick={copyCmd}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:opacity-90 transition-opacity shrink-0 whitespace-nowrap"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>

        <form onSubmit={handleSaveServer} className="space-y-2 pt-2 border-t border-black/10 dark:border-white/10">
          <label htmlFor="litem-server-url" className="block text-xs font-semibold">
            Streaming Server URL (for standalone APK)
          </label>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
            The APK connects to this LiteM server for music search and audio streams.
          </p>
          <div className="flex gap-2">
            <input
              id="litem-server-url"
              type="url"
              value={serverInput}
              onChange={(e) => setServerInput(e.target.value)}
              placeholder={DEFAULT_ANDROID_SERVER_URL}
              className="flex-1 h-9 px-3 rounded-lg border border-black/10 dark:border-white/10 bg-neutral-50 dark:bg-[#0B0D10] font-mono-num text-xs focus:outline-none focus:border-rose-500"
            />
            <button
              type="submit"
              className="px-3.5 h-9 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white whitespace-nowrap shrink-0"
            >
              Save URL
            </button>
          </div>
          {serverMsg && (
            <p className="text-[11px] text-emerald-500 font-medium">{serverMsg}</p>
          )}
        </form>
      </div>
    </div>
  );
}
