export function FocusFrameLogo({ className = "w-10 h-10" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 128 128"
      className={`${className} shrink-0 select-none`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient
          id="ffLogoGrad"
          x1="16"
          y1="16"
          x2="112"
          y2="112"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#818cf8" />
          <stop offset="50%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#22d3ee" />
        </linearGradient>
        <linearGradient
          id="ffIrisGrad"
          x1="44"
          y1="44"
          x2="84"
          y2="84"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#a78bfa" />
          <stop offset="60%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#34d399" />
        </linearGradient>
      </defs>
      <rect
        x="12"
        y="12"
        width="104"
        height="104"
        rx="28"
        fill="#09090b"
        stroke="#27272a"
        strokeWidth="2.5"
      />
      <path
        d="M30 42V30H42"
        stroke="url(#ffLogoGrad)"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M98 42V30H86"
        stroke="url(#ffLogoGrad)"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M30 86V98H42"
        stroke="url(#ffLogoGrad)"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M98 86V98H86"
        stroke="url(#ffLogoGrad)"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <line x1="64" y1="21" x2="64" y2="25" stroke="#38bdf8" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="64" y1="103" x2="64" y2="107" stroke="#38bdf8" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="21" y1="64" x2="25" y2="64" stroke="#38bdf8" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="103" y1="64" x2="107" y2="64" stroke="#38bdf8" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="64" cy="64" r="33" stroke="url(#ffLogoGrad)" strokeWidth="3.5" />
      <circle cx="64" cy="64" r="22" fill="#0c0a09" stroke="#38bdf8" strokeWidth="1.2" />
      <path d="M64 42C72 42 80 48 84 56L64 64Z" fill="url(#ffIrisGrad)" opacity="0.85" />
      <path d="M86 64C86 72 80 80 72 84L64 64Z" fill="url(#ffIrisGrad)" opacity="0.85" />
      <path d="M64 86C56 86 48 80 44 72L64 64Z" fill="url(#ffIrisGrad)" opacity="0.85" />
      <path d="M42 64C42 56 48 48 56 44L64 64Z" fill="url(#ffIrisGrad)" opacity="0.85" />
      <circle cx="58" cy="58" r="3.2" fill="#ffffff" opacity="0.9" />
    </svg>
  );
}