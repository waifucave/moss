// A side chat's tab: what the person asks beside a coding session, while its agent works on. With no chat yet the tab is a field for the first
// question over the session's earlier side chats; the chat begins with that question (an opened tab makes nothing). With one it is that
// chat's conversation and composer (`AgentTab`), under its name and the way back to the list. A closed tab leaves the chat in the list;
// only the person deletes one.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { MossIcon, useApprovals, useCore, useMenu, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { quoteOf, reasonOf, sideTitle, type SideAsk, type SideDraft } from "./beside";
import { IconBack, IconMore, IconSideChat } from "./icons";
import type { ShellRoute } from "./Shell";
import { S } from "./strings";
import { AgentTab } from "./Tabs";

export interface SideChatProps {
  /** The session it stands beside. */
  main: string;
  /** Where the session runs now: a side chat begun before a move stays where it was. */
  computer?: string;
  /** The chat this tab shows; none yet: the page to begin one. */
  chat?: string;
  /** The session's side chats, the one last used first. */
  chats: readonly SessionView[];
  ask?: SideAsk;
  draft?: SideDraft;
  onEdit?: () => void;
  /** Why this session's agent can't hold a side chat, when it can't. */
  off?: string;
  onAsk: (question: string, about?: string) => void;
  /** Shows a chat in this tab; none: the list. */
  onOpen: (id: string | undefined) => void;
  navigate: (to: ShellRoute) => void;
}

/** Whether a chat is on another environment than its session: the session moved after it began. */
const stayed = (chat: SessionView | undefined, computer: string | undefined): boolean => chat !== undefined && computer !== undefined && chat.computer.toLowerCase() !== computer.toLowerCase();

export function SideChat(p: SideChatProps) {
  return p.chat === undefined ? <Begin {...p} /> : <Chat key={p.chat} {...p} chat={p.chat} />;
}

function Begin({ chats: known, computer, ask, draft: box, onEdit, off, onAsk, onOpen }: SideChatProps) {
  // The window hears of new and changed sessions, never of a deleted one: the list is read again as it shows.
  const api = usePluginApi();
  const ids = known.map((c) => c.id).join(" ");
  const [there, setThere] = useState<{ of: string; ids: ReadonlySet<string> } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void Promise.resolve(api.sessions?.list?.()).then((all) => { if (live && all) setThere({ of: ids, ids: new Set(all.map((s) => s.id)) }); }, () => undefined);
    return () => { live = false; };
  }, [api, ids]);
  const chats = there?.of === ids ? known.filter((c) => there.ids.has(c.id)) : known;
  const [draft, setDraft] = useState(() => ask?.text ?? box?.read().text ?? "");
  const [about, setAbout] = useState(() => ask?.about ?? box?.read().about);
  const field = useRef<HTMLTextAreaElement>(null);
  const going = ask?.going === true;
  useEffect(() => { if (!going) field.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // "Ask about this" under another answer, while this tab is still empty.
  useEffect(() => { if (ask?.about !== undefined) { setAbout(ask.about); field.current?.focus(); } }, [ask]);
  useEffect(() => { if (ask?.text !== undefined) setDraft(ask.text); }, [ask?.text]);
  useEffect(() => { if (!going) box?.write(draft, about); }, [draft, about, going]); // eslint-disable-line react-hooks/exhaustive-deps
  // As tall as its words, up to the rule's most.
  useEffect(() => { const el = field.current; if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }, [draft]);
  const send = () => { if (draft.trim() !== "" && !going) onAsk(draft.trim(), about); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };
  return (
    <div className="cl-side" data-side-chat="new">
      <div className="cl-side__list">
        {chats.length === 0 ? <p className="cl-side__hint">{off ?? S.sideHint}</p> : (
          <>
            <h2 className="cl-side__label">{S.sideEarlier}</h2>
            <ul>
              {chats.map((c) => (
                <li key={c.id}><button type="button" className="cl-side__row" data-side-row={c.id} onClick={() => onOpen(c.id)}><IconSideChat /><span>{sideTitle(c)}</span>{stayed(c, computer) && <small>{S.sideOn(c.computer)}</small>}</button></li>
              ))}
            </ul>
          </>
        )}
      </div>
      {off === undefined && (
        <div className="cl-side__ask">
          {ask?.note !== undefined && <p className="cl-side__note" role="status">{ask.note}</p>}
          <div className="cl-side__box">
            {about !== undefined && (
              <div className="cl-side__about">
                <span title={S.sideAbout}>{quoteOf(about)}</span>
                <button type="button" aria-label={S.sideAboutOff} title={S.sideAboutOff} disabled={going} onClick={() => { onEdit?.(); setAbout(undefined); field.current?.focus(); }}><MossIcon name="close" size={12} /></button>
              </div>
            )}
            <div className="cl-side__line">
              <textarea ref={field} rows={1} className="cl-side__field" aria-label={S.sidePlaceholder} placeholder={S.sidePlaceholder} value={draft} disabled={going} onChange={(e) => { if (ask?.text !== undefined) onEdit?.(); setDraft(e.target.value); }} onKeyDown={onKey} />
              <button type="button" className="cl-side__send" aria-label={S.sideSend} title={S.sideSend} aria-busy={going || undefined} disabled={going || draft.trim() === ""} onClick={send}><MossIcon name="arrow-up" size={16} /></button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Chat({ main, computer, chat, chats, ask, onOpen, navigate }: SideChatProps & { chat: string }) {
  const core = useCore();
  const api = usePluginApi();
  const menu = useMenu();
  const [naming, setNaming] = useState<string | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const view = chats.find((c) => c.id === chat);
  const known = view !== undefined;
  // The card that asks about deleting it: once it is answered, the chat is here or gone.
  const { cards } = useApprovals();
  const [deleting, setDeleting] = useState<string | undefined>(undefined);
  const waits = deleting !== undefined && cards.some((c) => c.id === deleting);
  // A chat deleted now, or since this tab was kept: back to the list. One made a moment ago is only not listed yet.
  useEffect(() => {
    if (known && deleting === undefined) return;
    let live = true;
    const look = () => void Promise.resolve(api.sessions?.get?.(chat)).then((v) => { if (live && v === undefined) onOpen(undefined); }, (err: unknown) => { if (live && /no session/i.test(reasonOf(err))) onOpen(undefined); });
    look();
    // The deletion follows the answer by a moment.
    const timers = [500, 2_000].map((ms) => setTimeout(look, ms));
    return () => { live = false; timers.forEach(clearTimeout); };
  }, [known, chat, deleting, waits]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = (method: string, params: unknown) => { setNote(undefined); void core?.call(method as never, params as never).catch((err: unknown) => setNote(reasonOf(err))); };
  const rename = () => {
    const title = naming?.trim();
    setNaming(undefined);
    if (title && title !== view?.title) act("session.organize", { id: chat, edit: { title } });
  };
  const more = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    void Promise.resolve(menu([{ id: "rename", label: S.sideRename }, { id: "delete", label: S.sideDelete }], { x: r.left, y: r.bottom })).then((picked) => {
      if (picked === "rename") setNaming(sideTitle(view));
      if (picked === "delete") {
        setNote(undefined);
        core?.call("session.delete", { id: chat }).then((r: { card?: string } | undefined) => setDeleting(r?.card ?? ""), (err: unknown) => setNote(reasonOf(err)));
      }
    }, () => undefined);
  };
  const said = ask?.note !== undefined ? `${ask.note}${ask.text ? ` "${ask.text}"` : ""}` : note;
  return (
    <div className="cl-side" data-side-chat={chat}>
      <div className="cl-tasks-one__head">
        <button type="button" className="cl-tasks-one__back" aria-label={S.sideAll} title={S.sideAll} onClick={() => onOpen(undefined)}><IconBack /></button>
        {naming === undefined ? <span className="cl-tasks-one__title" title={sideTitle(view)}>{sideTitle(view)}</span> : (
          <input className="cl-side__name" aria-label={S.sideName} autoFocus maxLength={200} value={naming} onFocus={(e) => e.target.select()} onChange={(e) => setNaming(e.target.value)} onBlur={rename}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) rename(); else if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); setNaming(undefined); } }} />
        )}
        <button type="button" className="cl-tasks-one__back" aria-label={S.sideMore} title={S.sideMore} aria-haspopup="menu" onClick={(e) => more(e.currentTarget)}><IconMore /></button>
      </div>
      {stayed(view, computer) && <p className="cl-side__note" data-side-stayed="">{S.sideStayed(view!.computer)}</p>}
      {said !== undefined && <p className="cl-side__note" role="status">{said}</p>}
      <AgentTab props={{ app: "agent", session: chat, navigate, sendOnTo: main }} />
    </div>
  );
}
