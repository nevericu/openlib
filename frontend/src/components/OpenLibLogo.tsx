import React, { useId } from 'react';

interface OpenLibLogoProps {
  /** Pixel size of the square icon mark (default 36). */
  size?: number;
  /**
   * - `badge`: Full app-icon squircle with deep sapphire-indigo glass, aurora, open orbital halo, AI prism & sculpted open book.
   * - `emblem`: Floating mark without the outer squircle container (for subtle decorative / empty-state / watermark spots).
   */
  variant?: 'badge' | 'emblem';
  /** Adds a subtle ambient pulse to the central AI spark (e.g. splash/loading screen). */
  animated?: boolean;
  className?: string;
}

/**
 * OpenLib brand mark — fuses an open multi-layered book (original + bilingual illuminated spreads)
 * with a futuristic open orbital portal ("O") and central AI knowledge prism.
 */
export const OpenLibLogo: React.FC<OpenLibLogoProps> = ({
  size = 36,
  variant = 'badge',
  animated = false,
  className = '',
}) => {
  // Unique per-instance SVG IDs so multiple logos on one page never clash in <defs>.
  const uid = useId().replace(/:/g, '');
  const id = (name: string) => `ol-${name}-${uid}`;
  const isCompact = size <= 36;

  if (variant === 'emblem') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="64 96 384 336"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`shrink-0 select-none ${className}`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={id('orb-l')} x1="184" y1="208" x2="226" y2="112" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6366F1" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#818CF8" />
          </linearGradient>
          <linearGradient id={id('orb-r')} x1="328" y1="208" x2="286" y2="112" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#0891B2" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#22D3EE" />
          </linearGradient>
          <linearGradient id={id('spark')} x1="256" y1="132" x2="256" y2="224" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#818CF8" />
            <stop offset="100%" stopColor="#06B6D4" />
          </linearGradient>
          <linearGradient id={id('page-l')} x1="100" y1="216" x2="252" y2="380" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6366F1" />
            <stop offset="100%" stopColor="#4338CA" />
          </linearGradient>
          <linearGradient id={id('page-r')} x1="412" y1="216" x2="260" y2="380" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#22D3EE" />
            <stop offset="100%" stopColor="#4F46E5" />
          </linearGradient>
          <linearGradient id={id('cover')} x1="74" y1="364" x2="438" y2="364" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4338CA" />
            <stop offset="100%" stopColor="#0891B2" />
          </linearGradient>
        </defs>

        <path d="M 185.6 204.9 A 74 74 0 0 1 223.6 115.5" stroke={`url(#${id('orb-l')})`} strokeWidth="11" strokeLinecap="round" />
        <path d="M 288.4 115.5 A 74 74 0 0 1 326.4 204.9" stroke={`url(#${id('orb-r')})`} strokeWidth="11" strokeLinecap="round" />
        <circle cx="223.6" cy="115.5" r="7" fill="#6366F1" />
        <circle cx="288.4" cy="115.5" r="7" fill="#06B6D4" />

        <path
          d="M 256 134 C 262 162, 270 172, 294 178 C 270 184, 262 194, 256 222 C 250 194, 242 184, 218 178 C 242 172, 250 162, 256 134 Z"
          fill={`url(#${id('spark')})`}
          className={animated ? 'ol-spark-pulse' : undefined}
        />

        <path
          d="M 80 352 C 138 352, 206 365, 248 398 C 253 402, 259 402, 264 398 C 306 365, 374 352, 432 352 C 436.4 352, 440 355.6, 440 360 C 440 364.4, 436.4 368, 432 368 C 374 368, 309 381, 267 413 C 260.5 418, 251.5 418, 245 413 C 203 381, 138 368, 80 368 C 75.6 368, 72 364.4, 72 360 C 72 355.6, 75.6 352, 80 352 Z"
          fill={`url(#${id('cover')})`}
          fillOpacity="0.85"
        />

        <path
          d="M 252 266 C 222 232, 168 216, 114 220 C 105 220.6, 98 227.5, 98 236 L 98 325 C 98 333, 104.5 339, 112.5 339 C 166 337, 218 349, 252 380 Z"
          fill={`url(#${id('page-l')})`}
        />
        <path
          d="M 260 266 C 290 232, 344 216, 398 220 C 407 220.6, 414 227.5, 414 236 L 414 325 C 414 333, 407.5 339, 399.5 339 C 346 337, 294 349, 260 380 Z"
          fill={`url(#${id('page-r')})`}
        />

        <path d="M 126 254 C 164 252, 200 260, 228 278" stroke="#FFFFFF" strokeOpacity="0.5" strokeWidth="8.5" strokeLinecap="round" />
        <path d="M 126 282 C 164 280, 200 288, 228 306" stroke="#FFFFFF" strokeOpacity="0.38" strokeWidth="8.5" strokeLinecap="round" />
        <path d="M 386 254 C 348 252, 312 260, 284 278" stroke="#FFFFFF" strokeOpacity="0.5" strokeWidth="8.5" strokeLinecap="round" />
        <path d="M 386 282 C 348 280, 312 288, 284 306" stroke="#FFFFFF" strokeOpacity="0.72" strokeWidth="8.5" strokeLinecap="round" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 select-none ${className}`}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={id('clip')}>
          <rect width="512" height="512" rx="116" />
        </clipPath>

        <linearGradient id={id('bg')} x1="24" y1="16" x2="488" y2="496" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0B1028" />
          <stop offset="48%" stopColor="#141A40" />
          <stop offset="100%" stopColor="#090D22" />
        </linearGradient>

        <linearGradient id={id('sheen')} x1="128" y1="0" x2="360" y2="280" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.09" />
          <stop offset="55%" stopColor="#A5B4FC" stopOpacity="0.02" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>

        <radialGradient id={id('aurora-top')} cx="256" cy="166" r="245" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#22D3EE" stopOpacity="0.32" />
          <stop offset="42%" stopColor="#6366F1" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#0B1028" stopOpacity="0" />
        </radialGradient>

        <radialGradient id={id('aurora-bot')} cx="256" cy="396" r="220" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4F46E5" stopOpacity="0.38" />
          <stop offset="55%" stopColor="#1E1B4B" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#090D22" stopOpacity="0" />
        </radialGradient>

        <linearGradient id={id('rim')} x1="0" y1="0" x2="512" y2="512" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C7D2FE" stopOpacity="0.6" />
          <stop offset="32%" stopColor="#67E8F9" stopOpacity="0.3" />
          <stop offset="68%" stopColor="#6366F1" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#A5B4FC" stopOpacity="0.45" />
        </linearGradient>

        <linearGradient id={id('orbit-l')} x1="184" y1="208" x2="226" y2="112" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6366F1" stopOpacity="0.28" />
          <stop offset="55%" stopColor="#818CF8" stopOpacity="0.94" />
          <stop offset="100%" stopColor="#E0E7FF" stopOpacity="1" />
        </linearGradient>

        <linearGradient id={id('orbit-r')} x1="328" y1="208" x2="286" y2="112" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0891B2" stopOpacity="0.28" />
          <stop offset="55%" stopColor="#22D3EE" stopOpacity="0.96" />
          <stop offset="100%" stopColor="#ECFEFF" stopOpacity="1" />
        </linearGradient>

        <linearGradient id={id('spark')} x1="256" y1="132" x2="256" y2="224" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="55%" stopColor="#E0F2FE" />
          <stop offset="100%" stopColor="#67E8F9" />
        </linearGradient>

        <linearGradient id={id('beam')} x1="256" y1="204" x2="256" y2="394" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#67E8F9" stopOpacity="0" />
          <stop offset="28%" stopColor="#67E8F9" stopOpacity="0.88" />
          <stop offset="68%" stopColor="#E0F2FE" stopOpacity="1" />
          <stop offset="100%" stopColor="#818CF8" stopOpacity="0.45" />
        </linearGradient>

        <linearGradient id={id('cover')} x1="74" y1="364" x2="438" y2="364" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4338CA" />
          <stop offset="50%" stopColor="#6366F1" />
          <stop offset="100%" stopColor="#0891B2" />
        </linearGradient>

        <linearGradient id={id('back-l')} x1="80" y1="234" x2="254" y2="392" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#A5B4FC" stopOpacity="0.52" />
          <stop offset="100%" stopColor="#3730A3" stopOpacity="0.62" />
        </linearGradient>

        <linearGradient id={id('back-r')} x1="432" y1="234" x2="258" y2="392" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#67E8F9" stopOpacity="0.52" />
          <stop offset="100%" stopColor="#0E7490" stopOpacity="0.58" />
        </linearGradient>

        <linearGradient id={id('page-l')} x1="100" y1="216" x2="252" y2="380" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F8FAFF" />
          <stop offset="46%" stopColor="#C7D2FE" />
          <stop offset="86%" stopColor="#818CF8" />
          <stop offset="100%" stopColor="#4F46E5" />
        </linearGradient>

        <linearGradient id={id('page-r')} x1="412" y1="216" x2="260" y2="380" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F0FDFA" />
          <stop offset="46%" stopColor="#A5F3FC" />
          <stop offset="84%" stopColor="#38BDF8" />
          <stop offset="100%" stopColor="#4F46E5" />
        </linearGradient>

        <linearGradient id={id('edge-l')} x1="98" y1="220" x2="252" y2="266" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#C7D2FE" stopOpacity="0.35" />
        </linearGradient>

        <linearGradient id={id('edge-r')} x1="414" y1="220" x2="260" y2="266" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#A5F3FC" stopOpacity="0.35" />
        </linearGradient>

        {!isCompact && (
          <filter id={id('glow')} x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="10" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        )}
      </defs>

      <g clipPath={`url(#${id('clip')})`}>
        <rect width="512" height="512" fill={`url(#${id('bg')})`} />
        <rect width="512" height="512" fill={`url(#${id('aurora-top')})`} />
        <rect width="512" height="512" fill={`url(#${id('aurora-bot')})`} />
        <path d="M 0 0 L 512 0 L 512 190 Q 256 260 0 190 Z" fill={`url(#${id('sheen')})`} />

        {/* Subtle Precision Tech Reticle (rendered clearly at medium/large sizes) */}
        {!isCompact && (
          <>
            <circle cx="256" cy="188" r="144" stroke="#818CF8" strokeOpacity="0.12" strokeWidth="1.5" />
            <circle cx="256" cy="188" r="206" stroke="#22D3EE" strokeOpacity="0.09" strokeWidth="1.5" strokeDasharray="6 11" />
            <line x1="256" y1="34" x2="256" y2="478" stroke="#A5B4FC" strokeOpacity="0.07" strokeWidth="1.5" />
          </>
        )}

        <g transform="translate(256, 252) scale(1.035) translate(-256, -260)">
        {/* Open Orbital Halo ("O" Portal) */}
        <g filter={!isCompact ? `url(#${id('glow')})` : undefined}>
          <path
            d="M 185.6 204.9 A 74 74 0 0 1 223.6 115.5"
            stroke={`url(#${id('orbit-l')})`}
            strokeWidth={isCompact ? 14 : 10}
            strokeLinecap="round"
          />
          <path
            d="M 288.4 115.5 A 74 74 0 0 1 326.4 204.9"
            stroke={`url(#${id('orbit-r')})`}
            strokeWidth={isCompact ? 14 : 10}
            strokeLinecap="round"
          />
        </g>

        <circle cx="223.6" cy="115.5" r={isCompact ? 8 : 6} fill="#EEF2FF" />
        <circle cx="288.4" cy="115.5" r={isCompact ? 8 : 6} fill="#ECFEFF" />
        {!isCompact && (
          <>
            <circle cx="223.6" cy="115.5" r="11" fill="#818CF8" fillOpacity="0.32" />
            <circle cx="288.4" cy="115.5" r="11" fill="#22D3EE" fillOpacity="0.36" />
          </>
        )}

        {/* Central AI Knowledge Prism */}
        <g filter={!isCompact ? `url(#${id('glow')})` : undefined} className={animated ? 'ol-spark-pulse' : undefined}>
          <path
            d="M 256 134 C 262 162, 270 172, 294 178 C 270 184, 262 194, 256 222 C 250 194, 242 184, 218 178 C 242 172, 250 162, 256 134 Z"
            fill={`url(#${id('spark')})`}
          />
          <path
            d="M 256 154 C 259 169, 264 175, 276 178 C 264 181, 259 187, 256 202 C 253 187, 248 181, 236 178 C 248 175, 253 169, 256 154 Z"
            fill="#FFFFFF"
          />
        </g>

        {/* Hardcover Spine Cradle */}
        <path
          d="M 80 352 C 138 352, 206 365, 248 398 C 253 402, 259 402, 264 398 C 306 365, 374 352, 432 352 C 436.4 352, 440 355.6, 440 360 C 440 364.4, 436.4 368, 432 368 C 374 368, 309 381, 267 413 C 260.5 418, 251.5 418, 245 413 C 203 381, 138 368, 80 368 C 75.6 368, 72 364.4, 72 360 C 72 355.6, 75.6 352, 80 352 Z"
          fill={`url(#${id('cover')})`}
        />

        {/* Secondary Fanned Pages */}
        <path
          d="M 253 274 C 221 246, 158 232, 94 236 C 86 236.5, 80 242.5, 80 250 L 80 342 C 80 349.5, 86 355, 93.5 355 C 154 353, 214 364, 253 393 Z"
          fill={`url(#${id('back-l')})`}
        />
        <path
          d="M 259 274 C 291 246, 354 232, 418 236 C 426 236.5, 432 242.5, 432 250 L 432 342 C 432 349.5, 426 355, 418.5 355 C 358 353, 298 364, 259 393 Z"
          fill={`url(#${id('back-r')})`}
        />

        {/* Primary Illuminated Open Spread */}
        <path
          d="M 252 266 C 222 232, 168 216, 114 220 C 105 220.6, 98 227.5, 98 236 L 98 325 C 98 333, 104.5 339, 112.5 339 C 166 337, 218 349, 252 380 Z"
          fill={`url(#${id('page-l')})`}
        />
        <path
          d="M 260 266 C 290 232, 344 216, 398 220 C 407 220.6, 414 227.5, 414 236 L 414 325 C 414 333, 407.5 339, 399.5 339 C 346 337, 294 349, 260 380 Z"
          fill={`url(#${id('page-r')})`}
        />

        {/* Page Top-Edge Specular Highlights */}
        <path
          d="M 101 232 C 104 224.5, 110 221, 116 220.5 C 169 216.5, 222 232, 251 266"
          stroke={`url(#${id('edge-l')})`}
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d="M 411 232 C 408 224.5, 402 221, 396 220.5 C 343 216.5, 290 232, 261 266"
          stroke={`url(#${id('edge-r')})`}
          strokeWidth="2.5"
          strokeLinecap="round"
        />

        {/* Structured Bilingual Text / Data Lines (hidden at tiny sizes to stay crisp) */}
        {!isCompact && (
          <>
            <path d="M 126 254 C 164 252, 200 260, 228 278" stroke="#1E1B4B" strokeOpacity="0.34" strokeWidth="8.5" strokeLinecap="round" />
            <path d="M 126 282 C 164 280, 200 288, 228 306" stroke="#1E1B4B" strokeOpacity="0.28" strokeWidth="8.5" strokeLinecap="round" />
            <path d="M 126 310 C 155 309, 182 314, 204 326" stroke="#1E1B4B" strokeOpacity="0.22" strokeWidth="8.5" strokeLinecap="round" />

            <path d="M 386 254 C 348 252, 312 260, 284 278" stroke="#0F172A" strokeOpacity="0.26" strokeWidth="8.5" strokeLinecap="round" />
            <path d="M 386 282 C 348 280, 312 288, 284 306" stroke="#0284C7" strokeOpacity="0.62" strokeWidth="8.5" strokeLinecap="round" />
            <path d="M 386 310 C 357 309, 330 314, 308 326" stroke="#0F172A" strokeOpacity="0.22" strokeWidth="8.5" strokeLinecap="round" />
          </>
        )}

        {/* Central Photonic Spine Seam */}
        <line
          x1="256"
          y1="218"
          x2="256"
          y2="394"
          stroke={`url(#${id('beam')})`}
          strokeWidth={isCompact ? 6 : 4}
          strokeLinecap="round"
        />
        {!isCompact && <circle cx="256" cy="268" r="4.5" fill="#ECFEFF" />}
        </g>
      </g>

      {/* Outer Precision Glass Bezel */}
      <rect
        x="3"
        y="3"
        width="506"
        height="506"
        rx="113"
        stroke={`url(#${id('rim')})`}
        strokeWidth={isCompact ? 8 : 5}
      />
    </svg>
  );
};

interface OpenLibBrandProps {
  size?: 'sm' | 'md' | 'lg';
  subtitle?: string;
  showWordmark?: boolean;
  className?: string;
}

/**
 * Horizontal brand lockup combining the OpenLib icon with crisp geometric typography.
 */
export const OpenLibBrand: React.FC<OpenLibBrandProps> = ({
  size = 'md',
  subtitle,
  showWordmark = true,
  className = '',
}) => {
  const iconSize = size === 'sm' ? 30 : size === 'lg' ? 48 : 34;
  const titleClass =
    size === 'sm'
      ? 'text-[14px]'
      : size === 'lg'
      ? 'text-[22px]'
      : 'text-[15px]';

  return (
    <div className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      <OpenLibLogo
        size={iconSize}
        className={
          size === 'lg'
            ? 'drop-shadow-[0_6px_16px_rgba(79,70,229,0.28)]'
            : 'drop-shadow-[0_2px_6px_rgba(79,70,229,0.22)]'
        }
      />
      {showWordmark && (
        <div className="min-w-0">
          <div className={`${titleClass} font-bold tracking-tight leading-tight flex items-baseline truncate`}>
            <span className="text-[var(--ink-primary)]">Open</span>
            <span className="ol-wordmark-accent">Lib</span>
          </div>
          {subtitle && (
            <div className="text-[11.5px] text-[var(--ink-muted)] truncate mt-0.5 leading-snug">
              {subtitle}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
