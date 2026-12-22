// A plugin's description is plain text with one piece of Markdown kept: `code` between backticks is drawn as code
// (a bundled plugin's "`claude`"). Nothing else is read as Markdown.
import type { ReactNode } from "react";

/** The description with each `…` span as inline code and every other character as it is. */
export function withCode(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`)/).map((part, i) =>
    part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
      <code key={i} className="cl-plugin-index__code">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

/** The same text with the backticks taken out, for a tooltip. */
export function withoutTicks(text: string): string {
  return text.replace(/`([^`\n]+)`/g, "$1");
}
