import { useState } from 'react';

const FALLBACK_COVERS = [
  '/src/assets/images/litem_focus_mix_1796465922179.jpg',
  '/src/assets/images/litem_night_drive_1796465920494.jpg',
  '/src/assets/images/litem_acoustic_calm_1796465922602.jpg',
];

function pickFallback(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return FALLBACK_COVERS[Math.abs(hash) % FALLBACK_COVERS.length];
}

interface ArtworkProps {
  src?: string;
  alt: string;
  seed: string;
  className?: string;
}

export function Artwork({ src, alt, seed, className = 'w-11 h-11 rounded-lg' }: ArtworkProps) {
  const [failed, setFailed] = useState(false);
  const resolvedSrc = !src || failed ? pickFallback(seed) : src;

  return (
    <div
      className={`relative overflow-hidden bg-neutral-200 dark:bg-[#181C23] shrink-0 ${className}`}
    >
      <img
        src={resolvedSrc}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => {
          if (!failed) setFailed(true);
        }}
        className="w-full h-full object-cover block"
      />
    </div>
  );
}
