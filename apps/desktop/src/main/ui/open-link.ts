// A link in a plugin's part, opened in the person's browser (`moss:open-link`, the plugin SDK's `useOpenLink`): an http or
// https address, on the person's own press in that part. Nothing else: no setting, no list of addresses.
/** A link a part may ask to open in the person's browser: an http or https address, as a URL parses it; anything else
 *  (another scheme, not an address) is undefined. */
export function linkTarget(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length === 0 || v.length > 4_000) return undefined;
  const s = v;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch { return undefined; }
}

/** A part's link, opened through `open` (the person's browser) only when it is an http or https address and the person
 *  pressed in that part (`pressed` spends the press); whether it was opened. */
export function openLinkFor(url: unknown, pressed: () => boolean, open: (url: string) => void): boolean {
  const link = linkTarget(url);
  if (link === undefined || !pressed()) return false;
  open(link);
  return true;
}
