// The system samples the desktop once, behind the transparent parts of the
// window. Never stack a Chromium blur on that plane. Keep this entry free of
// both React and Electron so the two main processes can share the options.
const clear = "#00000000";
export const windowBackdrops = {
  vibrancy: { backgroundColor: clear, vibrancy: "sidebar", visualEffectState: "followWindow" },
  acrylic: { backgroundColor: clear, backgroundMaterial: "acrylic" },
} as const;
