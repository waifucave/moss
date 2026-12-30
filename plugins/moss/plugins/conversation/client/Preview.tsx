import { clip } from "./format";

/** Keep the same preview budget. Only the tail fades, including on wrapped lines. */
export function Preview({ text, max }: { text: string; max: number }) {
  if (text.length <= max) return <>{text}</>;
  const shown = clip(text, max);
  const end = Array.from(shown).slice(-8).join("");
  return <bdi title={text}>{shown.slice(0, shown.length - end.length)}<span className="cl-conv-preview">{end}</span></bdi>;
}
