// What a card and a saved rule do with strings that come from a model or a plugin (#267's review, items 4 and 5).
//   * Characters that hide or reorder text (controls, bidi overrides and isolates, zero-width marks) never reach a
//     card: a name, a path or a device name loses them (`plainOf`); a command or a call's input, which the person
//     approves as it runs, shows each one as a visible `\u{…}` escape instead (`shownCode`), so nothing in it is
//     hidden and nothing reorders what is around it.
//   * A command that looks like it carries a credential is never offered "always" (`looksCredentialBearing`), and a
//     saved rule keeps only a hash of its key and a scrubbed display string (`ruleKeyHash`, `ruleDisplay`), never
//     the raw command.
import type { SealedValue } from "@waifucave/moss-protocol";
import { createHash } from "node:crypto";

/** What hides or reorders text: every control and format character (`Cc`, `Cf`: the bidi marks, embeddings,
 *  overrides and isolates, zero-width marks, the tag characters that can smuggle ASCII), every default-ignorable code
 *  point (variation selectors, the Hangul fillers, U+034F), the interlinear annotation marks and the line and
 *  paragraph separators, by property and, for engines that miss one, by name. Tab and newline are kept in code. */
const HIDING = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u3164\uFFA0\u2028\u2029\uFFF9-\uFFFB\uFE00-\uFE0F\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

/** A single-line name (a non-built-in tool, a path, a device): the hiding characters, tabs and newlines removed. */
export function plainOf(s: string): string {
  return s.replace(HIDING, "");
}

/** A command or a call's input as a card shows it: every hiding character as a visible escape. */
export function shownCode(s: string): string {
  return s.replace(HIDING, (c) => c === "\n" || c === "\t" ? c : `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}}`);
}

/** Programs that take a password after `-p`, where `-p <word>` is a credential (elsewhere `-p` is a port, a parent
 *  folder, a patch: `mkdir -p` keeps its "always"). */
const PASSWORD_P = /(?:^|[\s;&|(`])(?:\S*\/)?(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlshow|mariadb|mariadb-dump|mariadb-admin|sshpass|mongo|mongosh|mongodump|mongorestore|mongoexport|mongoimport|smbclient|ldapsearch|ldapmodify|ldapadd)\b[^;&|]*?\s-p\s*\S/i;

const CREDENTIAL_SHAPES: readonly RegExp[] = [
  // An auth header, a cookie, a bearer or basic credential.
  /\b(?:proxy-)?authorization\s*:/i,
  /\b(?:x-)?api[-_]?key\s*:/i,
  /\b(?:cookie|set-cookie|x-auth-token|x-access-token|private-token)\s*:/i,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\bbasic\s+[A-Za-z0-9+/]{8,}={0,2}/i,
  // A query parameter, an environment assignment or an option whose name says token, key, secret or password.
  /[?&;\s"'`(]-{0,2}[A-Za-z0-9_.-]*(?:token|key|secret|passw(?:or)?d|pwd|passwd|credential|auth|sig|signature)s?=\S/i,
  /^[A-Za-z0-9_.-]*(?:token|key|secret|passw(?:or)?d|pwd|credential)s?=\S/i,
  // A password option, and a password on a URL or curl's `-u user:password`.
  /(?:^|\s)--?(?:password|passwd|pass)(?:[=\s]|$)/i,
  /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/,
  /(?:^|\s)(?:-u|--user)\s*[^\s:]+:\S+/,
  // Well-known token shapes.
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** A long hex run (32 or more, letters and digits both). */
const HEX_RUN = /(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g;
/** A long base64 or base64url run: 24 or more between slashes (a path's folders are what slashes split), with upper
 *  case, lower case and digits mixed as random text has them. */
const B64_RUN = /[A-Za-z0-9+_-]{24,}={0,2}/g;

function randomLooking(run: string): boolean {
  let upper = 0, lower = 0, digit = 0;
  for (const c of run) {
    if (c >= "A" && c <= "Z") upper++;
    else if (c >= "a" && c <= "z") lower++;
    else if (c >= "0" && c <= "9") digit++;
  }
  return upper >= 4 && lower >= 4 && digit >= 2;
}

/** Whether `s` looks like it carries a credential: an auth header, a `token=` or `key=` parameter, a password option,
 *  a password in a URL, a known token shape, or a long hex or base64 run. Erring toward yes costs only the "always". */
export function looksCredentialBearing(s: string): boolean {
  if (CREDENTIAL_SHAPES.some((re) => re.test(s)) || PASSWORD_P.test(s)) return true;
  for (const m of s.matchAll(HEX_RUN)) if (/[a-fA-F]/.test(m[0]) && /[0-9]/.test(m[0])) return true;
  for (const m of s.matchAll(B64_RUN)) if (randomLooking(m[0])) return true;
  return false;
}

// Keeps its old spelling on purpose: signed or derived state on disk carries this value over from the old install.
/** The hash a saved rule matches on: a rule's key never sits on disk. */
export function ruleKeyHash(ruleKey: string): string {
  return createHash("sha256").update(`clover-saved-rule-v1\u0000${ruleKey}`).digest("hex");
}

/** The longest display string a saved rule keeps. */
export const RULE_DISPLAY_MAX = 200;

/** What a saved rule shows in a list: the key with hiding characters escaped, anything credential-shaped in it
 *  replaced (a key with one is never saved; this is the second guard), and clipped. */
export function ruleDisplay(ruleKey: string): string {
  let shown = shownCode(ruleKey).replace(/[\n\t]/g, " ");
  shown = shown.replace(HEX_RUN, "…").replace(B64_RUN, (m) => (randomLooking(m) ? "…" : m));
  shown = shown.replace(/((?:token|key|secret|passw(?:or)?d|pwd|credential|auth|sig|signature)s?=)[^\s&;"')]+/gi, "$1…");
  return shown.length > RULE_DISPLAY_MAX ? `${shown.slice(0, RULE_DISPLAY_MAX - 1)}…` : shown;
}

/** The card's limit counts UTF-16 units. Cut only between characters, and count the gap in characters. */
export function cardEnds(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const half = Math.floor((limit - 64) / 2);
  const start = text.slice(0, half).replace(/[\uD800-\uDBFF]$/, "");
  const end = text.slice(-half).replace(/^[\uDC00-\uDFFF]/, "");
  let omitted = 0;
  for (const _ of text.slice(start.length, text.length - end.length)) omitted++;
  return `${start}\n[${omitted} characters omitted / ${omitted}文字省略]\n${end}`;
}

/** Preserve the shape the preview reads. Shorten individual strings before encoding, so both phones
 *  and both sealed pages can still read every row, including those after a long value. */
export function cardInput(input: Record<string, unknown>, max: number): SealedValue {
  const encode = (code: string) => code.replace(HIDING, c => c === "\n" || c === "\t" ? c : "\\" + shownCode(c));
  const json = (code: string): SealedValue => ({ type: "code", language: "json", code });
  const whole = encode(JSON.stringify(input, null, 2));
  if (whole.length <= max) return json(whole);
  const compact = encode(JSON.stringify(input));
  if (compact.length <= max) return json(compact);
  const plain: unknown = JSON.parse(compact);
  for (let size = max; size >= 128; size = Math.floor(size / 2)) {
    const code = JSON.stringify(plain, (_, value) => typeof value === "string" ? cardEnds(value, size) : value);
    if (code.length <= max) return json(code);
  }
  // Even the keys or the number of items exceed the field. Keep both ends of the readable list.
  const lines = Object.entries(plain as Record<string, unknown>)
    .map(([key, value]) => `${JSON.stringify(key)} · ${JSON.stringify(value)}`).join("\n");
  return { type: "code", language: "text", code: cardEnds(shownCode(lines), max) };
}
