// How every time a model reads is written: `2026-12-24 13:20 +00:00`, by this environment's clock with its offset always there, so a time from another
// environment or from a routine compares with the person's. A length is `durationWords`.
import { wallOf } from "../routines/zone";
const two = (n: number): string => String(n).padStart(2, "0");

export function timeWords(at: number, zone?: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "an unknown time";
  if (zone) {
    const wall = wallOf(at, zone), offset = Math.round((wall - at) / 60000);
    return new Date(wall).toISOString().slice(0, 16).replace("T", " ") + " " +
      (offset < 0 ? "-" : "+") + two(Math.floor(Math.abs(offset) / 60)) + ":" + two(Math.abs(offset) % 60);
  }
  const off = -d.getTimezoneOffset(), a = Math.abs(off);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())} ${off < 0 ? "-" : "+"}${two(Math.floor(a / 60))}:${two(a % 60)}`;
}

/** A duration in plain words: "4.2 s", "3 min 5 s", "1 h 2 min". */
export function durationWords(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${Math.round(s - m * 60)} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
