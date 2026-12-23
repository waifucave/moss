// Whether a word of a connector's command or address carries a key. A connector with one there isn't offered: its command has to be shown on its
// OK card, and a key is never shown.
import { looksLikeSecret } from "../agents/plugin-backends";
import { looksSecret, redactUrl } from "../computer-use/browser/page-runtime/redact";

const named = (name: string): boolean => /^(?:proxy-?)?authorization$/i.test(name) || looksLikeSecret(name.replace(/^-+/, "").replaceAll("-", "_"));
/** A long run of letters and digits together, as keys in an address's path are. */
const RUN = /[A-Za-z0-9_-]{16,}/g;
const mixed = (s: string): boolean => (s.match(RUN) ?? []).some((r) => /\d/.test(r) && /[A-Za-z]/.test(r));

export function addressHoldsKey(address: string): boolean {
  let u: URL;
  try { u = new URL(address); } catch { return true; }
  return u.username !== "" || u.password !== "" || redactUrl(address) !== address || mixed(u.pathname) || [...u.searchParams].some(([k, v]) => v !== "" && (named(k) || mixed(v)));
}

export function commandHoldsKey(words: readonly string[]): boolean {
  return words.some((w, i) => {
    if (looksSecret(w) || /\bbearer\s+\S/i.test(w)) return true;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(w)) return addressHoldsKey(w);
    const own = /^(-{0,2}[A-Za-z][\w.-]*)\s*[=:]\s*(.+)$/s.exec(w);
    if (own !== null) return named(own[1]!) || (/^[a-z][a-z0-9+.-]*:\/\//i.test(own[2]!) && addressHoldsKey(own[2]!));
    // `--api-key abc`: the word after the flag.
    const flag = i > 0 ? /^--?([A-Za-z][\w-]*)$/.exec(words[i - 1]!) : null;
    return flag !== null && !w.startsWith("-") && named(flag[1]!);
  });
}
