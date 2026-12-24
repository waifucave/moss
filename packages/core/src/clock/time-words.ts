// How every time a model reads is written: `2026-12-24 13:20 +00:00`, by this environment's clock with its offset always there, so a time from another
// environment or from a routine compares with the person's. A length is `durationWords` (bots/deferred-commands.ts).
const two = (n: number): string => String(n).padStart(2, "0");

export function timeWords(at: number): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "an unknown time";
  const off = -d.getTimezoneOffset(), a = Math.abs(off);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())} ${off < 0 ? "-" : "+"}${two(Math.floor(a / 60))}:${two(a % 60)}`;
}
