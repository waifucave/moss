import { useId, useState } from "react";
import type { MessageContext } from "../context";
import { formatDuration } from "../format";
import { IconChevron } from "../icons";
import { Elapsed, RunningDots } from "../Running";
import { S } from "../strings";
import type { ThinkingItem } from "../types";

/** What the row says: the core's title when there is one, else "Thinking" while the block streams,
 *  else "Thought for 12s" (or "Thought"). A block whose turn ended without closing reads as done,
 *  never as thinking forever. */
export function thinkingLabel(item: ThinkingItem, turnLive: boolean): string {
  const title = item.title?.trim();
  const running = item.live && turnLive;
  if (title) return running || item.durationMs === undefined ? title : `${title} · ${formatDuration(item.durationMs)}`;
  if (running) return S.thinkingLive;
  return item.durationMs === undefined ? S.thinkingDone : S.thinkingFor(formatDuration(item.durationMs));
}

export function ThinkingRow({ item, ctx, defaultOpen = false }: { item: ThinkingItem; ctx: MessageContext; defaultOpen?: boolean }) {
  const [picked, setPicked] = useState<boolean | undefined>(undefined);
  const bodyId = useId();
  const running = item.live && ctx.turnLive;
  const text = item.text?.trim() ?? "";
  const canOpen = !running && (text.length > 0 || item.reasoning === "hidden");
  const open = picked ?? (defaultOpen || (ctx.stepsOpen === true && canOpen && text.length > 0));
  return (
    <div className="cl-conv-thinking" data-running={running || undefined} data-open={open || undefined}>
      <button
        type="button"
        className="cl-conv-thinking__toggle"
        aria-expanded={canOpen ? open : undefined}
        aria-controls={canOpen ? bodyId : undefined}
        disabled={!canOpen}
        onClick={() => setPicked(!open)}
      >
        {running && <RunningDots />}
        <span className="cl-conv-thinking__label">{thinkingLabel(item, ctx.turnLive)}</span>
        {running && <Elapsed since={item.at} now={ctx.now} />}
        {canOpen && (
          <span className="cl-conv-chevron" aria-hidden="true">
            <IconChevron />
          </span>
        )}
      </button>
      {open && (
        <div className="cl-conv-thinking__body" id={bodyId}>
          {item.reasoning === "hidden" || text.length === 0 ? S.thinkingHidden : text}
          {item.truncated && <div className="cl-conv-thinking__truncated">{S.thinkingTruncated}</div>}
        </div>
      )}
    </div>
  );
}
