// What a plugin frame's `allow` hands it (Chromium's permissions policy). Main's permission handlers are the other half of
// the two that need one (main/ui/microphone.ts, main/ui/clipboard.ts).

export function frameAllow(item: { layer: string; isolated?: true; autoplay?: true; microphone?: true }): string {
  const allow = [
    item.isolated === true || item.layer === "moss" ? "cross-origin-isolated" : "",
    // A frame may open the microphone when a plugin of its own layer holds `microphone` (the runtime's `microphone` flag;
    // main's permission handler answers by the same layer).
    item.microphone === true ? "microphone" : "",
    item.autoplay === true ? "autoplay" : "",
    // The app's own parts write the clipboard at a person's press. A plugin's own layer is not handed it, and reading
    // stays refused to all.
    item.layer === "moss" ? "clipboard-write" : "",
  ];
  return allow.filter((a) => a !== "").join("; ");
}
