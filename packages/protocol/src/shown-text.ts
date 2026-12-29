// The words of a text file as a person reads them, whatever wrote it, for the engine's library and the apps' previews. Only for showing: a
// file is never written back from this.

/** UTF-8; UTF-16 where the first two bytes say so (Excel's "Unicode text"); Shift_JIS where that makes Japanese of it (Excel's CSV on a
 *  Japanese computer); else western (Windows-1252). `cut`: these are a file's beginning, which may end inside a letter. */
export function shownText(bytes: Uint8Array, cut = false): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes, { stream: cut });
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes, { stream: cut });
  const whole = (encoding: "utf-8" | "shift_jis"): string | undefined => {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: cut }); } catch { return undefined; }
  };
  const utf8 = whole("utf-8");
  if (utf8 !== undefined) return utf8;
  // UTF-8 with a little damage: far more of its letters read than don't. Another encoding's bytes almost never make UTF-8 letters.
  const loose = new TextDecoder("utf-8").decode(bytes, { stream: cut });
  let read = 0, unread = 0;
  for (const ch of loose) if (ch === "\ufffd") unread++; else if (ch > "\u007f") read++;
  if (read > unread * 4) return loose;
  const japanese = whole("shift_jis");
  // Western text can pass as Shift_JIS too, with a lone sign here and there; Japanese has kana, or signs side by side.
  if (japanese !== undefined && /[\u3041-\u30ff]|[\u4e00-\u9fff]{2}/.test(japanese)) return japanese;
  return new TextDecoder("windows-1252").decode(bytes);
}
