// Lightweight inline SVG icon set. Stroke-based, inherits currentColor.
const P = {
  play: <path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" stroke="none" />,
  pause: <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none" />,
  next: <path d="M6 5.5v13l9-6.5-9-6.5ZM17 5v14" />,
  prev: <path d="M18 5.5v13l-9-6.5 9-6.5ZM7 5v14" />,
  shuffle: <path d="M3 7h3.5c2 0 3.5 1 4.5 3l2 4c1 2 2.5 3 4.5 3H21M3 17h3.5c2 0 3.5-1 4.5-3l2-4c1-2 2.5-3 4.5-3H21M18 4l3 3-3 3M18 14l3 3-3 3" />,
  repeat: <path d="M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4" />,
  repeat1: <path d="M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4M11 10.5l1-.7v4" />,
  heart: <path d="M12 20.2 4.9 13.5a4.6 4.6 0 0 1 0-6.7 4.8 4.8 0 0 1 6.8 0l.3.3.3-.3a4.8 4.8 0 0 1 6.8 0 4.6 4.6 0 0 1 0 6.7L12 20.2Z" />,
  heartFill: <path d="M12 20.6 4.6 13.7a4.9 4.9 0 0 1 0-7.1 5.1 5.1 0 0 1 7.2 0l.2.2.2-.2a5.1 5.1 0 0 1 7.2 0 4.9 4.9 0 0 1 0 7.1L12 20.6Z" fill="currentColor" stroke="none" />,
  bookmark: <path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4-7 4V4.5a1 1 0 0 1 1-1Z" />,
  bookmarkFill: <path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4-7 4V4.5a1 1 0 0 1 1-1Z" fill="currentColor" stroke="none" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  search: <path d="M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM16 16l4.5 4.5" />,
  home: <path d="M3.5 10.5 12 3l8.5 7.5V20a1 1 0 0 1-1 1h-5v-6h-5v6h-5a1 1 0 0 1-1-1v-9.5Z" />,
  library: <path d="M4 4v16M8.5 4v16M13 5l5.5 15" />,
  sparkle: <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3ZM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" />,
  bell: <path d="M18 9a6 6 0 1 0-12 0c0 5-2 6-2 7.5h16C20 15 18 14 18 9ZM10 20a2.2 2.2 0 0 0 4 0" />,
  user: <path d="M12 12a4.2 4.2 0 1 0 0-8.4A4.2 4.2 0 0 0 12 12ZM4.5 20.5c.8-3.6 3.8-5.5 7.5-5.5s6.7 1.9 7.5 5.5" />,
  users: <path d="M9 11a3.6 3.6 0 1 0 0-7.2A3.6 3.6 0 0 0 9 11ZM2.5 19.5c.7-3.1 3.2-4.8 6.5-4.8s5.8 1.7 6.5 4.8M16 11.2a3.1 3.1 0 1 0 0-6.2M17.5 14.9c2 .5 3.5 2 4 4.2" />,
  settings: <path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z" />,
  gear: <path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4ZM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.9 2.9l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.9-2.9l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.9-2.9l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.9 2.9l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />,
  logout: <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />,
  crown: <path d="M3 18h18l-1.5-9-4.5 4-3-7-3 7-4.5-4L3 18ZM3 21h18" />,
  shield: <path d="M12 3l7.5 3v5.5c0 4.6-3.1 8.3-7.5 9.5-4.4-1.2-7.5-4.9-7.5-9.5V6L12 3ZM9.2 12l2 2 3.8-4" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  verified: <path d="M12 1.8l2.5 1.9 3.1-.1 1 3 2.5 1.9-1 2.9 1 2.9-2.5 1.9-1 3-3.1-.1-2.5 1.9-2.5-1.9-3.1.1-1-3L3 14.4l1-2.9-1-2.9 2.5-1.9 1-3 3.1.1L12 1.8ZM8.6 12.3l2.3 2.3 4.6-4.9" />,
  verifiedFill: <path d="M12 1.8l2.5 1.9 3.1-.1 1 3 2.5 1.9-1 2.9 1 2.9-2.5 1.9-1 3-3.1-.1-2.5 1.9-2.5-1.9-3.1.1-1-3L3 14.4l1-2.9-1-2.9 2.5-1.9 1-3 3.1.1L12 1.8ZM8.2 12.4l2.5 2.5 5-5.3" fill="currentColor" stroke="#fff" strokeWidth="1.4" />,
  upload: <path d="M12 16V4M7 9l5-5 5 5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />,
  edit: <path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3ZM14.5 7.5l3 3" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  chevronUp: <path d="M6 15l6-6 6 6" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  chevronLeft: <path d="M15 6l-6 6 6 6" />,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  queue: <path d="M4 6h11M4 12h11M4 18h7M17 15v6l5-3-5-3Z" />,
  eye: <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />,
  eyeOff: <path d="M3 3l18 18M10.6 5.7A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.7 3.5M6.3 7.4A15.7 15.7 0 0 0 2.5 12S6 18.5 12 18.5a9.4 9.4 0 0 0 3.8-.8M9.9 9.9a3 3 0 0 0 4.2 4.2" />,
  mail: <path d="M3 6h18v12H3zM3 7l9 6 9-6" />,
  disc: <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />,
  music: <path d="M9 18V5l11-2v13M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3ZM20 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3Z" />,
  mic: <path d="M12 15a4 4 0 0 0 4-4V6a4 4 0 1 0-8 0v5a4 4 0 0 0 4 4ZM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" />,
  chart: <path d="M4 20V10M10 20V4M16 20v-8M21 20H3" />,
  volume: <path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />,
  volumeMute: <path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 9.5l5 5M21 9.5l-5 5" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3.2" />,
  arrowUp: <path d="M12 19V5M6 11l6-6 6 6" />,
  arrowDown: <path d="M12 5v14M6 13l6 6 6-6" />,
  send: <path d="M21 3 10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5 21 3Z" />,
  globe: <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3Z" />,
  lock: <path d="M5.5 11h13a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1ZM8 11V7.5a4 4 0 0 1 8 0V11" />,
  clock: <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 2" />,
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
  flag: <path d="M5 21V4M5 4h13l-3 4 3 4H5" />,
  gift: <path d="M4 11h16v10H4zM3 7h18v4H3zM12 7v14M12 7c-2-3.5-6-3-5.5-.5S10 7 12 7ZM12 7c2-3.5 6-3 5.5-.5S14 7 12 7Z" />,
  sun: <path d="M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM12 2v2.5M12 19.5V22M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2 12h2.5M19.5 12H22M4.2 19.8 6 18M18 6l1.8-1.8" />,
  list: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" strokeWidth="2.4" />,
  drag: <path d="M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01" strokeWidth="2.8" />,
  headphone: <path d="M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H5a1 1 0 0 1-1-1v-5ZM20 14h-3v6h2a1 1 0 0 0 1-1v-5Z" />,
  radio: <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14" />,
  folder: <path d="M3 6a1 1 0 0 1 1-1h5l2 2.5h9a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6Z" />,
  logoutAlt: <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3" />,
};

export function Icon({ name, size = 20, strokeWidth = 1.9, filled = false, className = '', style }) {
  const body = P[name] || P.music;
  const fillIcon = filled || name.endsWith('Fill');
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      className={className} style={style} aria-hidden="true" focusable="false"
    >
      {body}
    </svg>
  );
}

// The MOOD logo mark: a warm sun-disc with a mood-wave "M" and a sound arc.
export function MoodMark({ size = 42, className = '', glow = false }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden="true">
      <defs>
        <radialGradient id="mood-disc" cx="32%" cy="26%" r="92%">
          <stop offset="0%" stopColor="#fff0c8" />
          <stop offset="42%" stopColor="#ffc46b" />
          <stop offset="78%" stopColor="#f77f6a" />
          <stop offset="100%" stopColor="#c2417a" />
        </radialGradient>
        <linearGradient id="mood-ink" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#fffaf0" />
          <stop offset="100%" stopColor="#ffe2b8" />
        </linearGradient>
      </defs>
      {glow && <circle cx="32" cy="32" r="30" fill="url(#mood-disc)" opacity="0.5" filter="blur(4px)" />}
      <circle cx="32" cy="32" r="27" fill="url(#mood-disc)" />
      <circle cx="32" cy="32" r="27" fill="none" stroke="rgba(255,255,255,0.65)" strokeWidth="1.6" />
      {/* sound-wave arcs */}
      <path d="M13.5 32c2.5-8 6-12 8.5-12s5.5 8 8.5 18c2.6 8.5 5 12 7.5 12s5.5-5 8.5-13" fill="none" stroke="url(#mood-ink)" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="48.5" cy="25.5" r="2.6" fill="#fff7e6" />
    </svg>
  );
}

// Verified / Official Owner badge glyph.
export function VerifiedBadge({ verified, owner, size = 16, title }) {
  if (owner) return <Icon name="crown" size={size} className="v-ico owner" strokeWidth={2} title={title || 'Official Owner'} />;
  if (!verified) return null;
  return <Icon name="verifiedFill" size={size} className="v-ico verified" filled title={title || 'Verified'} />;
}
