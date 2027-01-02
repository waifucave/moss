// Small pieces several messages share.
import { useEffect, useRef, useState } from "react";
import { copyText, notCopied } from "@waifucave/moss-plugin-sdk/ui";
import { IconCheck, IconCopy, IconCross, IconDash, IconDots, IconPause } from "./icons";
import { S } from "./strings";
import type { ToolStatus } from "./types";

/** Copies `text` through the host's `onCopy`, or the clipboard when there is none, and says what came of it: "Copied"
 *  only once it was written. */
export function CopyButton({ text, label, onCopy }: { text: string; label: string; onCopy?: (text: string) => void | Promise<boolean> }) {
  const [copied, setCopied] = useState(false);
  const [why, setWhy] = useState<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const done = (ok: boolean): void => {
    clearTimeout(timer.current);
    setCopied(ok);
    setWhy(ok ? undefined : notCopied());
    if (ok) timer.current = setTimeout(() => setCopied(false), 1500);
  };
  const copy = () => {
    void Promise.resolve(onCopy ? onCopy(text) : copyText(text)).then((ok) => done(ok !== false), () => done(false));
  };
  return (
    <>
      <button type="button" className="cl-conv-copy" onClick={copy} aria-label={label} data-copied={copied || undefined}>
        {copied ? <IconCheck /> : <IconCopy />}
        <span className="cl-conv-copy__label">{copied ? S.copied : S.copy}</span>
      </button>
      {why !== undefined && <span className="cl-conv-copy__why" role="alert">{why}</span>}
    </>
  );
}

const STATUS_LABEL: Record<ToolStatus, string> = {
  get running() { return S.toolRunning; },
  get waiting() { return S.toolWaiting; },
  get succeeded() { return S.toolSucceeded; },
  get failed() { return S.toolFailed; },
  get interrupted() { return S.toolInterrupted; },
};

/** A tool's status as a shape: the mark carries the meaning, the label says it to a screen reader. */
export function StatusGlyph({ status }: { status: ToolStatus }) {
  const glyph = {
    running: <IconDots />,
    waiting: <IconPause />,
    succeeded: <IconCheck />,
    failed: <IconCross />,
    interrupted: <IconDash />,
  }[status];
  return (
    <span className="cl-conv-status" data-status={status} role="img" aria-label={STATUS_LABEL[status]}>
      {glyph}
    </span>
  );
}

export function statusLabel(status: ToolStatus): string {
  return STATUS_LABEL[status];
}
