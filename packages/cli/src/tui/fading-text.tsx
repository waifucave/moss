import React from "react";
import { Text } from "ink";
import stringWidth from "string-width";

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Terminal cells have a dim attribute. Leave the final few cells dim
 * only when the row actually overflows, without splitting a grapheme. */
export function FadingText({ text, columns }: { text: string; columns: number }) {
  if (stringWidth(text) <= columns) return <>{text}</>;
  let used = 0, solid = "", end = "";
  for (const { segment } of letters.segment(text)) {
    used += stringWidth(segment);
    if (used > columns) break;
    if (used <= columns - 4) solid += segment;
    else end += segment;
  }
  return <>{solid}<Text dimColor>{end}</Text></>;
}

export function MenuWords({ label, hint, columns, selected, accent }: {
  label: string; hint?: string; columns: number; selected: boolean; accent: string;
}) {
  const room = Math.max(1, columns);
  const left = room - stringWidth(label) - 3;
  return <>
    <Text inverse={selected} color={selected ? accent : undefined}><FadingText text={label} columns={room} /></Text>
    {hint && left > 0 ? <Text dimColor>{" — "}<FadingText text={hint} columns={left} /></Text> : null}
  </>;
}
