import { Check, Copy, Monitor, X } from 'lucide-react';
import { useState } from 'react';

interface WindowsDesktopModalProps {
  open: boolean;
  onClose: () => void;
}

export function WindowsDesktopModal({ open, onClose }: WindowsDesktopModalProps) {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const buildCmd = 'npm install && npm run build && npx @tauri-apps/cli build';

  const copyCmd = async () => {
    try {
      await navigator.clipboard.writeText(buildCmd);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="win-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#12151A] p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-rose-500/10 text-rose-500 flex items-center justify-center shrink-0">
              <Monitor className="w-5 h-5" />
            </div>
            <div>
              <h2 id="win-modal-title" className="font-display text-lg font-semibold">
                LiteM for Windows 10 (.exe)
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Native WebView2 desktop wrapper · Low memory footprint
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
            The project includes a pre-configured <strong>Tauri v2</strong> Windows 10 desktop
            wrapper inside <code className="font-mono-num text-xs">src-tauri/</code>. Unlike
            Electron apps that bundle an extra Chromium browser, Tauri uses Windows 10&apos;s built-in
            Edge WebView2 runtime—producing a compact installer and keeping background RAM usage
            minimal for 24/7 listening.
          </p>
          <ol className="list-decimal list-inside space-y-1.5 text-xs text-neutral-500 dark:text-neutral-400">
            <li>Install Rust (rustup) and Node.js 20+ on your Windows 10 PC.</li>
            <li>
              Run <code className="font-mono-num">build-win10.bat</code> in the project root, or execute:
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

        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          Output binary: <code className="font-mono-num">src-tauri/target/release/litem.exe</code> and
          NSIS installer in <code className="font-mono-num">src-tauri/target/release/bundle/nsis/</code>.
        </p>
      </div>
    </div>
  );
}
