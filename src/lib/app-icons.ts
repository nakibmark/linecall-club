/**
 * What Android and desktop browsers install the app with. public/manifest.webmanifest
 * lists the same ones. iPhones use src/app/apple-icon.png.
 */
export const APP_ICONS = [
  { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
  { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
  // Android cuts this one to its own shape, so the mark is smaller and the navy runs to the edges.
  { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
];
