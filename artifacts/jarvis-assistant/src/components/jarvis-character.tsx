import { useId } from 'react';

export type CharacterKind = 'blue' | 'green' | 'pink' | 'yellow' | 'orange';

const palettes: Record<CharacterKind, [string, string, string, string]> = {
  blue: ['#bcecff', '#8fa8f5', '#df99d8', '#6868bd'],
  green: ['#e3f59d', '#a9e77f', '#5acbb3', '#269c91'],
  pink: ['#ffc1dc', '#fa75b2', '#ffad89', '#d94c83'],
  yellow: ['#fff3a1', '#ffda65', '#ffa57c', '#d98a46'],
  orange: ['#ffd18a', '#ff9558', '#ef63ad', '#cf4d79'],
};
const shapes: Record<CharacterKind, string> = {
  blue: 'M43 76 C30 57 44 37 62 31 C71 12 100 13 113 32 C136 36 146 55 135 76 C155 88 151 113 135 124 C145 143 129 156 108 155 L64 155 C39 157 26 140 38 122 C20 109 23 86 43 76Z',
  green: 'M88 17 C117 17 138 51 145 89 C155 130 134 153 91 155 C49 157 26 136 34 97 C42 54 57 19 88 17Z',
  pink: 'M88 19 C101 17 111 39 119 48 C136 43 153 42 158 54 C164 68 146 82 138 90 C147 108 153 126 140 136 C128 145 107 134 92 128 C76 139 58 151 46 141 C34 131 42 111 48 94 C34 85 19 72 25 59 C31 46 51 48 66 50 C73 34 77 21 88 19Z',
  yellow: 'M89 20 C111 18 119 41 122 55 C145 54 159 70 157 88 C155 104 143 111 132 115 C137 135 122 151 103 151 C95 151 89 146 85 141 C73 155 51 150 44 137 C40 128 43 120 46 112 C26 104 20 89 25 73 C30 58 46 53 60 55 C63 35 72 21 89 20Z',
  orange: 'M89 17 C101 16 109 30 116 43 L148 108 C163 140 148 153 120 153 L55 153 C27 154 17 140 30 112 L63 43 C72 26 78 18 89 17Z',
};

export function JarvisCharacter({ kind = 'pink', className = '' }: { kind?: CharacterKind; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [light, mid, low, limb] = palettes[kind];
  const body = 'body' + id, clip = 'clip' + id, grain = 'grain' + id;
  return (
    <svg className={className} viewBox="0 0 180 190" aria-hidden="true">
      <defs>
        <radialGradient id={body} cx="32%" cy="22%" r="80%">
          <stop offset="0" stopColor={light} /><stop offset=".48" stopColor={mid} /><stop offset=".86" stopColor={low} /><stop offset="1" stopColor={limb} />
        </radialGradient>
        <clipPath id={clip}><path d={shapes[kind]} /></clipPath>
        <filter id={grain} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="3" stitchTiles="stitch" />
        </filter>
      </defs>
      <ellipse cx="90" cy="181" rx="51" ry="5" fill="#343047" opacity=".14" />
      <g fill={limb} stroke={limb} strokeLinecap="round">
        <path d="M69 139 L66 168 M108 139 L113 168" strokeWidth="13" />
        <path d="M64 168 Q52 170 51 176 Q58 181 74 177 L75 170Z M112 168 Q127 169 131 176 Q122 181 106 177 L105 170Z" />
        <path d="M40 100 Q27 108 23 126 M140 100 Q154 110 157 125" fill="none" strokeWidth="11" />
      </g>
      <path d={shapes[kind]} fill={`url(#${body})`} />
      <g clipPath={`url(#${clip})`} opacity=".19" style={{ mixBlendMode: 'soft-light' }}>
        <rect x="15" y="10" width="150" height="150" filter={`url(#${grain})`} />
      </g>
      <g>
        <ellipse cx="76" cy="86" rx="15" ry="17" fill="#fffaf3" />
        <ellipse cx="105" cy="86" rx="15" ry="17" fill="#fffaf3" />
        <ellipse cx="79" cy="88" rx="7.5" ry="9" fill="#282332" />
        <ellipse cx="108" cy="88" rx="7.5" ry="9" fill="#282332" />
        <circle cx="81" cy="85" r="2.5" fill="white" /><circle cx="110" cy="85" r="2.5" fill="white" />
        <ellipse cx="91" cy="105" rx="8" ry="5" fill={limb} />
      </g>
    </svg>
  );
}
