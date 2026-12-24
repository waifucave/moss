// A window of this part over the whole MOSS Code window, the sidebar too.
import { OverGround } from "@waifucave/moss-plugin-sdk/window-over";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function Over({ onAside, children }: { onAside(): void; children: ReactNode }) {
  // The window this part stands in: the gallery has many on one page.
  const [at, setAt] = useState<{ host: Element; before: HTMLElement | null } | undefined>();
  const here = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => setAt({ host: here.current?.closest(".cl-window") ?? document.body, before: document.activeElement instanceof HTMLElement ? document.activeElement : null }), []);
  return (
    <>
      <span ref={here} hidden />
      {at !== undefined && createPortal(<OverGround before={at.before} onAside={onAside}>{children}</OverGround>, at.host)}
    </>
  );
}
