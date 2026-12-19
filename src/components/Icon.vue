<script setup lang="ts">
/** 内联 SVG 图标（描边风格，类似 Material Symbols），不用 emoji 当图标。 */
const props = withDefaults(
  defineProps<{ name: string; size?: number; filled?: boolean; strokeWidth?: number }>(),
  { size: 24, filled: false, strokeWidth: 1.8 },
);

const PATHS: Record<string, string[]> = {
  book: [
    "M4 19.5A2.5 2.5 0 0 1 6.5 17H20",
    "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z",
  ],
  compass: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M15.5 8.5l-2 5-5 2 2-5z"],
  history: ["M3 12a9 9 0 1 0 2.6-6.4L3 8", "M3 3v5h5", "M12 7v5l3.5 2"],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M21 21l-4.3-4.3"],
  back: ["M19 12H5", "M12 19l-7-7 7-7"],
  heart: [
    "M12 20.7C6.4 17 3 13.6 3 9.9 3 7.2 5 5 7.6 5c1.7 0 3.4.9 4.4 2.4C13 5.9 14.7 5 16.4 5 19 5 21 7.2 21 9.9c0 3.7-3.4 7.1-9 10.8z",
  ],
  play: ["M7 4.5v15l13-7.5z"],
  sort: ["M7 4v13", "M4 14l3 3 3-3", "M17 20V7", "M14 10l3-3 3 3"],
  chevronDown: ["M6 9l6 6 6-6"],
  chevronUp: ["M18 15l-6-6-6 6"],
  x: ["M18 6L6 18", "M6 6l12 12"],
  plus: ["M12 5v14", "M5 12h14"],
  pin: ["M9 4h6l-1 7 3 3v2H7v-2l3-3z", "M12 16v5"],
  check: ["M20 6L9 17l-5-5"],
  scroll: ["M8 3h13v18H8z", "M3 7h5M3 12h5M3 17h5"],
  page: ["M5 3h14v18H5z", "M12 3v18"],
  prev: ["M15 5l-7 7 7 7"],
  next: ["M9 5l7 7-7 7"],
  alert: ["M12 3L2 20h20z", "M12 10v4", "M12 17.5h.01"],
  layers: ["M12 3l9 5-9 5-9-5z", "M3 13l9 5 9-5"],
  home: ["M3 10.5L12 3l9 7.5", "M5 9.5V21h14V9.5", "M9.5 21v-6h5v6"],
  menu: ["M4 6h16", "M4 12h16", "M4 18h16"],
  grid: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"],
  settings: [
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.9 2.9l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.9-2.9l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.9-2.9l.1.1a1.7 1.7 0 0 0 1.9.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5h0a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.9 2.9l-.1.1a1.7 1.7 0 0 0-.3 1.9v0a1.7 1.7 0 0 0 1.5 1h.1a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  ],
  info: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 11v5", "M12 8h.01"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3.5 2"],
  trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13", "M10 11v6", "M14 11v6"],
  chevronRight: ["M9 6l6 6-6 6"],
  refresh: ["M20 12a8 8 0 1 1-2.3-5.6L20 8", "M20 3v5h-5"],
  swap: ["M7 4L3 8l4 4", "M3 8h13", "M17 12l4 4-4 4", "M21 16H8"],
  sparkles: [
    "M11 4l1.6 4.4L17 10l-4.4 1.6L11 16l-1.6-4.4L5 10l4.4-1.6z",
    "M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z",
  ],
  moon: ["M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"],
  palette: [
    "M12 21a9 9 0 1 1 9-9c0 2.5-2 3.5-4 3.5h-2.2a2.3 2.3 0 0 0-1.7 3.8c.4.5.2 1.7-.9 1.7z",
    "M7.5 10.5h.01M12 7.5h.01M16.5 10.5h.01",
  ],
  cloud: ["M7 18a4.5 4.5 0 1 1 .6-8.95A5.5 5.5 0 0 1 18.3 11 3.8 3.8 0 0 1 17.5 18z"],
  download: ["M12 3v12", "M7 11l5 5 5-5", "M4 21h16"],
  upload: ["M12 15V3", "M7 7l5-5 5 5", "M4 21h16"],
  database: [
    "M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3z",
    "M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5",
    "M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  ],
  bell: [
    "M18 16v-5a6 6 0 1 0-12 0v5l-1.5 3h15z",
    "M10 21a2.2 2.2 0 0 0 4 0",
  ],
  image: [
    "M4 5h16v14H4z",
    "M4 16l5-5 3 3 3-3 5 5",
    "M9 9.5h.01",
  ],
  bookmark: ["M6 3h12v18l-6-4.5L6 21z"],
  globe: [
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
    "M3 12h18",
    "M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18",
  ],
  crop: [
    "M6 2v14a2 2 0 0 0 2 2h14",
    "M18 22V8a2 2 0 0 0-2-2H2",
  ],
  bookOpen: [
    "M12 6c-2-1.6-4.8-2.2-8-2v14c3.2-.2 6 .4 8 2 2-1.6 4.8-2.2 8-2V4c-3.2-.2-6 .4-8 2z",
    "M12 6v14",
  ],
  skipPrev: ["M6 5v14", "M19 5.5v13L9.5 12z"],
  skipNext: ["M18 5v14", "M5 5.5v13L14.5 12z"],
  toc: ["M9 6h11M9 12h11M9 18h11", "M4.5 6h.01M4.5 12h.01M4.5 18h.01"],
  moreVertical: ["M12 5h.01M12 12h.01M12 19h.01"],
  moreHorizontal: ["M5 12h.01M12 12h.01M19 12h.01"],
  sun: [
    "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z",
    "M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  ],
};
</script>

<template>
  <svg
    :width="props.size"
    :height="props.size"
    viewBox="0 0 24 24"
    :fill="props.filled ? 'currentColor' : 'none'"
    stroke="currentColor"
    :stroke-width="props.strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="(d, i) in PATHS[props.name] ?? []" :key="i" :d="d" />
  </svg>
</template>
