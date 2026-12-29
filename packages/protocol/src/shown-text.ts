// The words of a text file as a person reads them, whatever wrote it, for the engine's library and the apps' previews. Only for showing: a
// file is never written back from this.

/** UTF-8; UTF-16 where the first two bytes say so (Excel's "Unicode text"); Shift_JIS or EUC-JP where that makes Japanese of it (Excel's
 *  CSV on a Japanese computer, an older system's file); else western (Windows-1252). `cut`: these are a file's beginning, which may end
 *  inside a letter. */
export function shownText(bytes: Uint8Array, cut = false): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes, { stream: cut });
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes, { stream: cut });
  const utf8 = whole("utf-8", bytes, cut);
  if (utf8 !== undefined) return utf8;
  const { loose, read, unread } = asUtf8(bytes, cut);
  // UTF-8 with a little damage, plainly.
  if (read > unread * 4) return loose;
  const shiftJis = inShiftJis(bytes, cut);
  if (shiftJis !== undefined) return shiftJis;
  const eucJp = whole("euc-jp", bytes, cut);
  if (eucJp !== undefined && japanese(eucJp)) return eucJp;
  // A short file: as many letters read as UTF-8 as bytes don't.
  if (read > 0 && read >= unread) return loose;
  return new TextDecoder("windows-1252").decode(bytes);
}

/** A whole file's words where they are Japanese in Shift_JIS, by the same rule: for what goes on working with them, and must not take a
 *  western file for one. Undefined for everything else, UTF-8 with a little damage too. */
export function shiftJisText(bytes: Uint8Array): string | undefined {
  const { read, unread } = asUtf8(bytes, false);
  return unread === 0 || read > unread * 4 ? undefined : inShiftJis(bytes, false);
}

const whole = (encoding: "utf-8" | "shift_jis" | "euc-jp", bytes: Uint8Array, cut: boolean): string | undefined => {
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: cut }); } catch { return undefined; }
};

/** How many letters beyond ASCII read as UTF-8, and how many bytes don't. Another encoding's bytes seldom make UTF-8 letters. */
function asUtf8(bytes: Uint8Array, cut: boolean): { loose: string; read: number; unread: number } {
  const loose = new TextDecoder("utf-8").decode(bytes, { stream: cut });
  let read = 0, unread = 0;
  for (const ch of loose) if (ch === "\ufffd") unread++; else if (ch > "\u007f") read++;
  return { loose, read, unread };
}

function inShiftJis(bytes: Uint8Array, cut: boolean): string | undefined {
  const words = whole("shift_jis", bytes, cut);
  return words !== undefined && japanese(words) && kanaLeads(bytes) ? words : undefined;
}

/** Japanese has kana, or signs side by side. */
const japanese = (words: string): boolean => /[\u3041-\u30ff]|[\u4e00-\u9fff]{2}/.test(words);

/** Whether Shift_JIS's two-byte signs begin mostly where Japanese ones do (0x81 to 0x9F: punctuation, kana and the common kanji). Western
 *  accented letters (0xE0 and up) would begin the rare ones alone. */
function kanaLeads(bytes: Uint8Array): boolean {
  let common = 0, rare = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b >= 0x81 && b <= 0x9f) { common++; i++; }
    else if (b >= 0xe0 && b <= 0xfc) { rare++; i++; }
  }
  return common > 0 && common >= rare;
}
