// ============================================================================
// AETHERION — Pixelarticons-style 24x24 Crisp Inline Pixel-Art SVG Icons
// Inspired by https://icones.js.org/collection/pixelarticons (24x24 grid, 2px stroke)
// ============================================================================

const PATHS = {
  // Weapons / Target crosshair (pixelarticons:bullseye / gps)
  crosshair: 'M11 2h2v4h-2V2zm0 16h2v4h-2v-4zM2 11h4v2H2v-2zm16 0h4v2h-4v-2zM7 5h10v2H7V5zm0 12h10v2H7v-2zM5 7h2v10H5V7zm12 0h2v10h-2V7zm-6 4h2v2h-2v-2z',
  // Cruise fast-forward (pixelarticons:chevrons-horizontal / forward)
  cruise: 'M4 5h2v2h2v2h2v2h2v2h-2v2H8v2H6v2H4v-2h2v-2h2v-2h2v-2H8V9H6V7H4V5zm8 0h2v2h2v2h2v2h2v2h-2v2h-2v2h-2v2h-2v-2h2v-2h2v-2h2v-2h-2V9h-2V7h-2V5z',
  // Radar / Pulse scanner (pixelarticons:radio-signal)
  radar: 'M11 11h2v2h-2v-2zM8 8h2v2H8V8zm6 0h2v2h-2V8zm-6 6h2v2H8v-2zm6 0h2v2h-2v-2zM5 6h2v12H5V6zm12 0h2v12h-2V6zM3 8h2v8H3V8zm16 0h2v8h-2V8zM7 4h10v2H7V4zm0 14h10v2H7v-2z',
  // Homing missiles / Zap rocket (pixelarticons:zap / arrow-up)
  missile: 'M11 2h2v2h2v2h2v8h-2v2h-2v2h2v2h-2v2h-2v-2H9v-2h2v-2H9v-2H7V6h2V4h2V2zm0 4v8h2V6h-2z',
  // Archive / Book (pixelarticons:book-open)
  archive: 'M3 4h8v2h2V4h8v16h-8v-2h-2v2H3V4zm2 2v12h5V6H5zm9 0v12h5V6h-5z',
  // Shield / Ship emblem (pixelarticons:shield)
  shield: 'M4 3h16v10h-2v3h-2v2h-2v2h-4v-2H8v-2H6v-3H4V3zm2 2v7h2v3h2v2h4v-2h2v-3h2V5H6z',
  // Warning / Alert (pixelarticons:alert)
  alert: 'M11 3h2v2h2v4h2v4h2v4h2v4H3v-4h2v-4h2V9h2V5h2V3zm0 6v5h2V9h-2zm0 7v2h2v-2h-2z',
  // Boss / Skull (pixelarticons:android / skull-like emblem)
  boss: 'M6 3h12v2h2v10h-2v2h-2v4h-2v-2h-4v2H8v-4H6v-2H4V5h2V3zm2 6v3h3V9H8zm5 0v3h3V9h-3z',
  // Compass / Star Map (pixelarticons:map)
  map: 'M3 5h5v2h2V5h5v2h2V5h4v14h-5v-2h-2v2H9v-2H7v2H3V5zm2 2v10h2V7H5zm5 0v10h4V7h-4zm7 0v10h2V7h-2z',
  // Settings / Sliders (pixelarticons:sliders)
  sliders: 'M4 5h4v2H4V5zm6-1h4v4h-4V4zm6 1h4v2h-4V5zM4 11h10v2H4v-2zm12-1h4v4h-4v-4zM4 17h4v2H4v-2zm6-1h4v4h-4v-4zm6 1h4v2h-4v-2z',
  // Sound On (pixelarticons:volume-2)
  volumeOn: 'M11 3h2v18h-2v-2H9v-2H7v-2H3V9h4V7h2V5h2V3zm4 5h2v8h-2V8zm3-2h2v12h-2V6z',
  // Sound Off (pixelarticons:volume-x)
  volumeOff: 'M11 3h2v18h-2v-2H9v-2H7v-2H3V9h4V7h2V5h2V3zm4 5h2v2h2V8h2v2h-2v4h2v2h-2v-2h-2v2h-2v-2h2v-4h-2V8z',
  // Directional pointer arrow (pointing UP, rotate via CSS transform!)
  arrowUp: 'M11 3h2v2h2v2h2v2h2v2h-3v2h-2v-2h-1v8h-2v-8h-1v2H8v-2H5V9h2V7h2V5h2V3z',
  // Air Port / Anchor (pixelarticons:building / station)
  port: 'M11 2h2v4h4v2h-4v2h6v2h-2v8h-4v-4h-2v4H7v-8H5v-2h6V8H7V6h4V2z',
  // Radio wave (pixelarticons:cellular-signal-3)
  radio: 'M16 4h4v16h-4V4zm-6 5h4v11h-4V9zm-6 5h4v6H4v-6z',
  // Credits / Coin (pixelarticons:coin)
  coin: 'M8 3h8v2h2v2h2v10h-2v2h-2v2H8v-2H6v-2H4V7h2V5h2V3zm2 4v2h2v6h-2v2h4v-2h-1V9h1V7h-4z',
};

export function pixelIcon(name, size = 16, cls = '') {
  const d = PATHS[name] || PATHS.crosshair;
  return `<svg class="px-ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="${d}"/></svg>`;
}
