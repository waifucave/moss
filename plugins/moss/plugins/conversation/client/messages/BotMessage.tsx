import { useMemo, type ReactNode } from "react";
import type { MessageContext } from "../context";
import { formatTime } from "../format";
import { MarkdownText, StreamingMarkdown } from "../Markdown";
import { openUIFence } from "../openui/Block";
import { ReplyPictures } from "../openui/block-context";
import { useVisualPress } from "../openui/press";
import { CopyButton } from "../parts";
import { ReplyLines } from "../ShellLine";
import { Ago } from "../Running";
import { actionsFor, MessageActions, useMessageNote } from "./actions";
import { canBranch, Pin, SendOn } from "./beside";
import { IconBranch, IconSideChat } from "../icons";
import { ReplyFiles } from "./ReplyFiles";
import { S } from "../strings";
import type { BotItem } from "../types";

/** The bot's words. `final` marks its last word in a stretch of work, which alone carries its actions (copy, and the
 *  plugins' buttons, such as MOSS Voice's speak): a message between tool calls is a step, not the answer.
 *  `extra` is the reply's add-ons (`conversation.message.extra`) when a theme sets them in this row
 *  (`conversation.extra.inline`). */
export function BotMessage({ item, ctx, final, extra }: { item: BotItem; ctx: MessageContext; final?: boolean; extra?: ReactNode }) {
  const streaming = item.streaming === true;
  const openThread = ctx.actions.onOpenThread;
  const [note, setNote] = useMessageNote();
  const plugged = item.seq !== undefined ? actionsFor(ctx, "assistant") : [];
  // A fenced `openui-lang` block draws as live interface; a press in it is the person's next message (the view's).
  const press = useVisualPress();
  const { onBranch, onPin, onSideChat, onSendOn } = ctx.actions;
  // The commands in it that the person can run, and those they ran.
  const { onRunLine } = ctx.actions;
  const lines = useMemo(() => (onRunLine === undefined || item.seq === undefined ? undefined : { seq: item.seq, ran: ctx.ran, windows: ctx.windowsThere === true, ...(ctx.environment === undefined ? {} : { environment: ctx.environment }), actions: ctx.actions }), [onRunLine === undefined, item.seq, ctx.ran, ctx.windowsThere, ctx.environment, ctx.actions]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <article
      className="cl-conv-bot"
      data-kind="bot"
      data-streaming={streaming || undefined}
      aria-label={S.botSaid(ctx.botName)}
      aria-busy={streaming || undefined}
      title={formatTime(item.at, ctx.format)}
    >
      <ReplyPictures.Provider value={item.files ?? []}>
      <ReplyLines.Provider value={lines}>
      <div className="cl-conv-md" data-empty={item.text.length === 0 || undefined}>
        {streaming
          ? <StreamingMarkdown text={item.text} onOpenLink={ctx.actions.onOpenLink} onOpenFile={ctx.actions.onOpenFile} onCopy={ctx.actions.onCopy} renderFence={openUIFence} onAction={press} />
          : <MarkdownText text={item.text} onOpenLink={ctx.actions.onOpenLink} onOpenFile={ctx.actions.onOpenFile} onCopy={ctx.actions.onCopy} renderFence={openUIFence} onAction={press} />}
      </div>
      </ReplyLines.Provider>
      </ReplyPictures.Provider>
      {!streaming && item.files !== undefined && <ReplyFiles files={item.files} ctx={ctx} />}
      {item.interrupted && <div className="cl-conv-bot__interrupted">{S.interrupted}</div>}
      {openThread && item.threadId && !streaming && (
        <div className="cl-conv-event__actions">
          <button type="button" className="cl-conv-link-button" onClick={() => openThread(item.threadId!)}>
            {S.routineOpenRun}
          </button>
        </div>
      )}
      {final && !streaming && (
        <div className="cl-conv-bot__actions">
          {onSendOn !== undefined && item.text.trim() !== "" && <SendOn text={() => item.text} send={onSendOn} onNote={setNote} />}
          <CopyButton text={item.text} label={S.copyMessage} onCopy={ctx.actions.onCopy} />
          {onBranch !== undefined && canBranch(ctx.branchable, item.seq) && (
            <button type="button" className="cl-conv-action" data-beside="branch" aria-label={S.branch} title={S.branch} onClick={() => onBranch(item.seq!)}><IconBranch /></button>
          )}
          {onPin !== undefined && item.seq !== undefined && item.text.trim() !== "" && <Pin seq={item.seq} on={ctx.pinned?.has(item.seq) === true} pin={onPin} onNote={setNote} />}
          {plugged.length > 0 && <MessageActions actions={plugged} seq={item.seq!} ctx={ctx} onNote={setNote} />}
          {extra !== undefined && <div className="cl-conv__extra" data-inline="">{extra}</div>}
          {onSideChat !== undefined && item.text.trim() !== "" && (
            <button type="button" className="cl-conv-action" data-beside="side" aria-label={S.askBeside} title={S.askBeside} onClick={() => onSideChat(item.text)}><IconSideChat /></button>
          )}
          <Ago className="cl-conv-bot__time" at={item.at} now={ctx.now} format={ctx.format} />
        </div>
      )}
      {note !== undefined && (
        <div className="cl-conv-bot__note" role="status">
          {note}
        </div>
      )}
    </article>
  );
}
