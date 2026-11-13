/**
 * Animated HUD "core": concentric rings, tick marks and rotating arc segments
 * around a glowing centre. Original SVG artwork; its speed and colour follow
 * Jarvis's state.
 */
export type CoreState = 'online' | 'thinking' | 'listening' | 'speaking' | 'error';

const ticks = Array.from({ length: 60 }, (_, index) => index);

const stateLabel: Record<CoreState, string> = {
  online: 'standing by',
  thinking: 'processing',
  listening: 'listening',
  speaking: 'speaking',
  error: 'attention',
};

export function HudCore({ state, size = 132 }: { state: CoreState; size?: number }) {
  const tone = state === 'error' ? 'var(--hud-alert)' : state === 'listening' ? 'var(--hud-gold)' : 'var(--hud-cyan)';
  return (
    <div
      className={`hud-core hud-core--${state} relative grid shrink-0 place-items-center`}
      style={{ width: size, height: size, color: tone }}
      role="img"
      aria-label={`Jarvis core: ${stateLabel[state]}`}
      data-testid="hud-core"
    >
      <svg viewBox="0 0 200 200" className="absolute inset-0 size-full overflow-visible">
        <defs>
          <radialGradient id="hud-core-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" style={{ stopColor: "currentColor", stopOpacity: 0.95 }} />
            <stop offset="35%" style={{ stopColor: "currentColor", stopOpacity: 0.4 }} />
            <stop offset="100%" style={{ stopColor: "currentColor", stopOpacity: 0 }} />
          </radialGradient>
        </defs>

        {/* Outer tick ring */}
        <g className="hud-spin-slow" style={{ transformOrigin: '100px 100px' }}>
          {ticks.map((tick) => (
            <line
              key={tick}
              x1="100"
              y1="6"
              x2="100"
              y2={tick % 5 === 0 ? 15 : 11}
              stroke="currentColor"
              strokeOpacity={tick % 5 === 0 ? 0.9 : 0.4}
              strokeWidth={tick % 5 === 0 ? 1.6 : 1}
              transform={`rotate(${tick * 6} 100 100)`}
            />
          ))}
        </g>

        {/* Segmented ring, counter-rotating */}
        <g className="hud-spin-reverse" style={{ transformOrigin: '100px 100px' }}>
          <circle cx="100" cy="100" r="74" fill="none" stroke="currentColor" strokeOpacity="0.85" strokeWidth="3" strokeDasharray="38 12 8 12" />
        </g>

        {/* Thin full ring */}
        <circle cx="100" cy="100" r="86" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1" />

        {/* Fast arc */}
        <g className="hud-spin-fast" style={{ transformOrigin: '100px 100px' }}>
          <circle cx="100" cy="100" r="60" fill="none" stroke="currentColor" strokeOpacity="0.9" strokeWidth="2" strokeDasharray="70 307" strokeLinecap="round" />
          <circle cx="100" cy="100" r="60" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" strokeDasharray="20 357" strokeDashoffset="-180" strokeLinecap="round" />
        </g>

        {/* Inner triangle frame */}
        <g className="hud-spin-slow" style={{ transformOrigin: '100px 100px' }}>
          <polygon points="100,58 136,121 64,121" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.2" />
        </g>

        {/* Glowing centre */}
        <circle cx="100" cy="100" r="44" fill="url(#hud-core-glow)" className="hud-core-pulse" />
        <circle cx="100" cy="100" r="18" fill="none" stroke="currentColor" strokeWidth="2" className="hud-core-pulse" />
        <circle cx="100" cy="100" r="7" fill="currentColor" />
      </svg>
      <span className="pointer-events-none absolute -bottom-6 font-mono text-[9px] uppercase tracking-[0.28em] text-[hsl(var(--primary))] hud-glow-text">
        {stateLabel[state]}
      </span>
    </div>
  );
}
