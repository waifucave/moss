// `session.delete` (the deletion lane, item 3): the person deletes a session or a bot's conversation, from an app (on
// the engine's card) or their own terminal. The host deletes the transcript (and the sessions it started); what is kept
// beside each goes after (`session-files.ts`); a bot's conversation then opens again, empty.
import { missing } from "../sessions/missing";
import { journalUnread, noneUnread } from "./journal";
import { SESSIONS_METHODS, type SessionView } from "@waifucave/moss-protocol";
import type { PhoneMay } from "../rpc/phone-door";
import { awayError } from "../links/away";
import { ContractError } from "../contracts/common";
import { handler, type CardOpener, type MethodHandler } from "../devices/rpc";
import { byThePerson, requirePerson } from "./person";
import { tombstoneConversation, tombstoneSessions } from "./tombstones";
import { journalSessionDeletion, LeftBehind, removeSessionFiles, removeWhatIsLeft, unjournalSessions, type SessionFileDeps } from "./session-files";
import { agentSessionsOf, placedOf } from "./agent-sessions";
import { orderThere, settleThere, unorderThere, type PlacedDeps } from "./placed";
import { MOSS_CODE_ID } from "../agents/moss-code/backend";
import { IN_PROCESS_BACKEND_ID } from "../runtime-sdk/turn-loop/subagent-backend";
import { nameInLine } from "../approvals/title-name";

export interface SessionDeletionMethodsDeps {
  home: string;
  phoneMay?: PhoneMay;
  /** The keeper must also see and check the phone's identity and confirmation. */
  phoneDeleteThere?(computer: string, id: string, by: { device: string; client: "ios" | "android" }): Promise<void>;
  phoneDeleted?(ids: readonly string[]): void;
  host: {
    /** The side chats beside a session, which go with it. */
    sideChats?(id: string): SessionView[];
    get(id: string): SessionView | undefined;
    list?(): readonly SessionView[];
    /** A session and all that `remove` deletes with it. */
    goesWith(id: string): SessionView[];
    remove(id: string): Promise<{ id: string; bot?: string; kind: string }[]>;
    /** Whether it is the copy of a session another environment keeps. */
    runsElsewhere?(id: string): boolean;
    keptHere?(id: string): boolean;
    /** Whether one that isn't in the list may be here all the same (`DurableSessionHost.unsure`). */
    unsure?(id: string): boolean;
    /** Whether every session here is in the list (`DurableSessionHost.wholeList`). */
    wholeList?(): boolean;
    /** The person's session icons: a deleted session's icon record is cleared, so the other computers drop it too. */
    icons?: { set(id: string, icon: undefined): boolean };
  };
  bots?: {
    mainSession(bot: string): string;
    conversationDeleted(bot: string): Promise<void>;
    sessionRemoved(id: string): void;
    /** The bots whose conversations this computer runs (the main computer's): a conversation is deleted only there, where
     *  its copy is the one the others follow. */
    botsRunHere?(): string[];
  };
  openCard: CardOpener;
  files?: Omit<SessionFileDeps, "home">;
  /** This computer's tree name: a session another computer runs is deleted there, not here. */
  computer?(): string;
  /** A coding session another environment keeps, deleted there (the link's `session.delete`): `up` whether that one can be reached
   *  now, `delete` deletes it; one that isn't there any more is fine. */
  there?: { up(computer: string): boolean; /** Whether it was one of the person's environments and isn't any more. */ out?(computer: string): boolean; delete(computer: string, id: string): Promise<void> };
  /** Takes sessions of an environment that is out off the lists of all of the person's environments (`PutAway`). */
  putAway?(ids: readonly string[], computer: string): Promise<void>;
  /** The computers that run agents for sessions kept here. */
  placed?: PlacedDeps;
  /** What was deleted, for whoever keeps a list of sessions' files. */
  gone?(ids: readonly string[]): void;
  now?(): number;
  log?(line: string): void;
}

/** What this deletion means across the person's computers, in the card's words. */
export const ONLY_HERE = "Your other environments keep their copies until you delete it there too. This environment never takes them back.";

const isMain = (deps: SessionDeletionMethodsDeps, v: SessionView): boolean => {
  if (v.kind !== "bot" || v.bot === undefined || !deps.bots) return false;
  try {
    return deps.bots.mainSession(v.bot) === v.id;
  } catch {
    return false;
  }
};

/** Deletes one session and what it started, then what is kept beside each. */
export async function deleteSession(deps: SessionDeletionMethodsDeps, id: string): Promise<string[]> {
  const v = deps.host.get(id);
  if (!v) throw missing(deps.host, id);
  const main = isMain(deps, v) ? v.bot : undefined;
  const at = deps.now?.() ?? Date.now();
  // Before anything goes: sync never brings it back (a conversation reopens empty under its id, so only what was
  // written before now is refused there).
  // (No other environment ever had a private chat: nothing is written down of it.)
  if (main !== undefined) tombstoneConversation(deps.home, id, at);
  else if (v.private !== true) tombstoneSessions(deps.home, [id], at);
  // The journal first: a stop from here on is finished at the next start. With each, the runtime's saved sessions that go with it, which
  // only its record names.
  const with_ = deps.host.goesWith(id);
  // What of it can't be read now goes once it can be (`clearDeleted`): a side chat, an agent, or another version of a chat, its first one too.
  const roots = deps.host.wholeList?.() !== false || v.private === true ? undefined : with_.flatMap((s) => s.chat?.version?.root ?? []).filter((r, i, all) => all.indexOf(r) === i && !with_.some((s) => s.id === r));
  if (roots !== undefined) {
    tombstoneSessions(deps.home, roots, at);
    journalUnread(deps.home, [...with_.map((s) => ({ id: s.id, ...(s.id === id && main !== undefined ? { before: at } : {}) })), ...roots.map((r) => ({ id: r }))]);
  }
  const going = with_.map((s) => ({ id: s.id, ...(s.bot === undefined ? {} : { bot: s.bot }), kind: s.kind as string }));
  const saved = await agentSessionsOf(deps.home, going);
  journalSessionDeletion(deps.home, going.map((s) => ({ ...s, saved: saved.get(s.id) ?? [] })));
  if (deps.placed !== undefined) orderThere(deps.home, (await placedOf(deps.home, going, deps.placed.self())).map((p) => ({ ...p, saved: saved.get(p.id) ?? [] })));
  let removed: { id: string; bot?: string; kind: string }[];
  try {
    removed = await deps.host.remove(id);
  } catch (err) {
    // Those still there are off the journal, so a start never removes a live session's files.
    const stays = going.map((s) => s.id).filter((s) => deps.host.get(s) !== undefined);
    unjournalSessions(deps.home, stays.includes(id) ? [...stays, ...(roots ?? [])] : stays);
    unorderThere(deps.home, stays);
    throw err;
  }
  if (v.private !== true) tombstoneSessions(deps.home, removed.map((s) => s.id).filter((s) => s !== id), at);
  journalSessionDeletion(deps.home, removed);
  let left: LeftBehind | undefined;
  await removeSessionFiles(filesOf(deps), removed).catch((err: unknown) => { if (!(err instanceof LeftBehind)) throw err; left = err; });
  for (const s of removed) {
    deps.bots?.sessionRemoved(s.id);
    try {
      deps.host.icons?.set(s.id, undefined);
    } catch (err) {
      deps.log?.(`session ${s.id}: its icon wasn't cleared (${err instanceof Error ? err.name : "error"})`);
    }
  }
  if (main !== undefined) await deps.bots?.conversationDeleted(main);
  const ids = removed.map((s) => s.id);
  deps.gone?.(ids);
  if (left !== undefined) throw left;
  return ids;
}

/** What is said of the computers that ran agents of the deleted sessions, before and after: one that can't be reached now is told when it is back. */
export function placedRows(deps: { placed?: PlacedDeps }, computers: readonly string[]): { label: string; value: string }[] {
  return [...new Set(computers)].map((c) => ({ label: `On ${c}`, value: deps.placed?.up(c) === true ? "what its agents kept there is deleted too" : "it can't be reached now; what its agents kept there is deleted once it is back" }));
}

const filesOf = (deps: Pick<SessionDeletionMethodsDeps, "home" | "files" | "log">): SessionFileDeps => ({ home: deps.home, ...(deps.files ?? {}), ...(deps.log ? { log: deps.log } : {}) });

/** The agents that keep their conversations with MOSS; another maker's keeps its own, in its program's files, which are not MOSS's to delete. */
const keptByMoss: ReadonlySet<string> = new Set([MOSS_CODE_ID, IN_PROCESS_BACKEND_ID]);
export const AGENT_KEEPS = "what an agent of another maker keeps in its own files";

/** The keeper's side of `there.delete`: a coding session this computer keeps, which the person deleted on another of theirs. */
export async function deleteKeptHere(deps: SessionDeletionMethodsDeps, id: string): Promise<{ ok: true }> {
  const v = deps.host.get(id);
  if (v !== undefined) {
    if ((v.kind !== "coding" && v.kind !== "agent") || deps.computer === undefined || v.computer !== deps.computer() || deps.host.runsElsewhere?.(id) === true) throw new ContractError("refused", "That session isn't kept here.");
    await deleteSession(deps, id);
  } else if (deps.host.unsure?.(id) === true) {
    // It can't be read now: written down as deleted, so it never comes back, and removed once it can be (`clearDeleted`).
    tombstoneSessions(deps.home, [id], deps.now?.() ?? Date.now());
    journalUnread(deps.home, [{ id }]);
    deps.gone?.([id]);
  }
  return { ok: true };
}

/** What the person deleted while it couldn't be read here, and can be now: gone as if it had been read then, with what goes with it. Never throws; what
 *  couldn't be removed is on the journal, tried again at the next start. */
export async function clearDeleted(deps: SessionDeletionMethodsDeps & { host: { takeLeftDeleted(): { id: string; bot?: string; kind: string }[]; removeRecord(s: { id: string; bot?: string }): void; wholeList(): boolean } }): Promise<void> {
  const left = deps.host.takeLeftDeleted();
  try {
    if (left.length === 0) { if (deps.host.wholeList()) noneUnread(deps.home); return; }
    // (What a deleted session had started goes for good too.)
    tombstoneSessions(deps.home, left.map((s) => s.id), deps.now?.() ?? Date.now());
    const saved = await agentSessionsOf(deps.home, left), going = left.map((s) => ({ ...s, saved: saved.get(s.id) ?? [] }));
    journalSessionDeletion(deps.home, going);
    for (const s of left) deps.host.removeRecord(s);
    await removeSessionFiles(filesOf(deps), going);
    for (const s of left) deps.bots?.sessionRemoved(s.id);
    // What they had started, and could be read all along.
    const gone = new Set(left.map((s) => s.id));
    for (const s of deps.host.list?.() ?? []) if ((gone.has(s.parent ?? "") || gone.has(s.sideOf ?? "")) && deps.host.get(s.id) !== undefined) await deleteSession(deps, s.id);
    if (deps.host.wholeList()) noneUnread(deps.home);
  } catch (err) {
    deps.log?.(`[sessions] what was deleted while it couldn't be read: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** This environment's copies of sessions another one keeps, let go of (`PutAway`): the conversation's copy and its place on the list. No file beside it goes
 *  (a chat that moved away has left its folder here), and nothing is written down as deleted, so they can come again. */
export async function letGoOfCopies(deps: SessionDeletionMethodsDeps, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    if (deps.host.get(id) === undefined || deps.host.runsElsewhere?.(id) !== true) continue;
    const removed = await deps.host.remove(id);
    for (const s of removed) deps.bots?.sessionRemoved(s.id);
    deps.gone?.(removed.map((s) => s.id));
  }
}

/** Only sessions the person's Code list offers, and the side chats of one of them. An archived row is still on that list.
 * The host owns the complete set of versions, side chats and children removed by a deletion. */
function listedCodingSession(deps: SessionDeletionMethodsDeps, id: string): SessionView {
  const rows = deps.host.list?.() ?? [], row = rows.find((s) => s.id === id);
  const listed = (s: SessionView | undefined) => s?.kind === "coding" && s.bot === undefined && !s.private && s.sideOf === undefined && (s.parent === undefined || s.under !== undefined);
  if (!row || !(row.sideOf === undefined ? listed(row) : row.kind === "coding" && row.bot === undefined && !row.private && listed(rows.find((s) => s.id === row.sideOf)))) {
    throw new ContractError("refused", "Only a coding session in your session list can be deleted here.");
  }
  return row;
}

async function phoneDelete(deps: SessionDeletionMethodsDeps, id: string, by: { device: string; client: "ios" | "android" }, carried: boolean) {
  const row = listedCodingSession(deps, id);
  const elsewhere = deps.host.runsElsewhere?.(id) === true;
  if (elsewhere) {
    const computer = row.computer;
    if (carried || !deps.phoneDeleteThere || !deps.there || deps.there.out?.(computer) || !deps.there.up(computer)) {
      throw new ContractError("computer_offline", computer + " is offline, so this session can’t be deleted now.");
    }
    // Never use the desktop's older unqualified delete or the remove-from-lists fallback.
    await deps.phoneDeleteThere(computer, id, by);
    // The keeper's removal event may have arrived with the reply.
    if (!deps.host.get(id)) return { applied: true as const };
    if (!deps.host.runsElsewhere?.(id) || listedCodingSession(deps, id).computer !== computer) {
      throw new ContractError("refused", "The session moved. Check your session list.");
    }
  } else if (deps.host.keptHere?.(id) !== true || (deps.computer && deps.computer() !== row.computer)) {
    throw new ContractError("refused", "Open the session on the environment that keeps it.");
  }
  const placed = !deps.placed || elsewhere ? [] : await placedOf(deps.home, deps.host.goesWith(id).map((s) => ({ id: s.id, ...(s.bot === undefined ? {} : { bot: s.bot }) })), deps.placed.self());
  const ids = await deleteSession(deps, id).catch((err: unknown) => {
    if (!elsewhere && err instanceof LeftBehind) deps.phoneDeleted?.(err.sessions);
    throw err;
  });
  if (!elsewhere) deps.phoneDeleted?.(ids);
  const later = !deps.placed || !placed.length ? [] : (await settleThere(deps.home, deps.placed, undefined, deps.log)).filter((c) => placed.some((s) => s.computer === c));
  return { applied: true as const, ...(later.length ? { later: later.slice(0, 64) } : {}) };
}

export function sessionDeletionMethods(deps: SessionDeletionMethodsDeps): Record<string, MethodHandler> {
  const M = SESSIONS_METHODS;
  return {
    [M.sessionDelete.name]: handler(M.sessionDelete, async (p, ctx) => {
      const { caller } = ctx;
      if (caller.kind === "user" && (caller.client === "ios" || caller.client === "android") &&
          caller.device && deps.phoneMay?.(caller.device) === true) {
        if (p.confirm !== true) throw new ContractError("refused", "Confirm deletion on your phone first.");
        return phoneDelete(deps, p.id, { device: caller.device, client: caller.client }, ctx.from !== undefined);
      }
      requirePerson(ctx, "delete a session");
      // (Asked of the person where they pressed it, on another of their environments.)
      if (ctx.from !== undefined) return { applied: true as const, ...(await deleteKeptHere(deps, p.id)) };
      const v = deps.host.get(p.id);
      if (!v) throw missing(deps.host, p.id);
      const main = isMain(deps, v);
      /** The other environment that keeps it. */
      let kept: string | undefined;
      /** It said the session is deleted there. */
      let goneThere = false;
      /** It is deleted, and some of its files are still there. */
      let left: LeftBehind | undefined;
      const placed = deps.placed === undefined || kept !== undefined ? [] : await placedOf(deps.home, deps.host.goesWith(p.id).map((s) => ({ id: s.id, ...(s.bot === undefined ? {} : { bot: s.bot }) })), deps.placed.self());
      const others = deps.host.goesWith(p.id).some((s) => s.backend !== undefined && !keptByMoss.has(s.backend));
      if (main && v.bot !== undefined && deps.bots?.botsRunHere !== undefined && !deps.bots.botsRunHere().includes(v.bot)) {
        throw new ContractError("refused", `${v.bot}'s conversation runs on another environment: delete it there, where the copy the others follow is kept`);
      }
      if (!main && deps.computer !== undefined && v.computer !== undefined && v.computer !== deps.computer()) {
        if ((v.kind !== "coding" && v.kind !== "agent") || deps.there === undefined || deps.host.runsElsewhere?.(p.id) !== true) throw new ContractError("refused", `this session runs on ${v.computer}: delete it there`);
        const there = v.computer;
        if (deps.putAway !== undefined && deps.there.out?.(there) === true) {
          // A project's main session: with those of its sessions that are there too.
          const its = v.project?.id === v.id ? (deps.host.list?.() ?? []).filter((s) => s.project?.id === v.id && s.id !== v.id && s.computer === there && deps.host.runsElsewhere?.(s.id) === true) : [];
          const go = [...new Set([...its, v].flatMap((s) => deps.host.goesWith(s.id).map((x) => x.id)))];
          return byThePerson(ctx, {
            what: "take a session off the lists", confirm: p.confirm, openCard: deps.openCard,
            card: {
              change: "session-delete", title: "Take this session off your lists?", yes: "Take off", asks: "Take a session off?", does: `take ${nameInLine(v.title) ?? "this session"} off your lists. The session itself stays there`,
              what: `${there} isn't one of your environments any more. The session itself stays there. It goes from the lists of all your environments, and is back if ${there} is ever paired again.`,
              rows: [
                { label: "The session", value: (v.title ?? "").trim() || p.id }, { label: "Its id", value: p.id },
                { label: "Goes with it", value: "the copies of its conversation on your environments; files stay" },
                ...(its.length === 0 ? [] : [{ label: its.length === 1 ? "With it, of its project" : `With it, ${its.length} of its project`, value: its.slice(0, 20).map((s) => (s.title ?? "").trim() || "Session").join(", ") }]),
              ],
            },
            run: async () => {
              if (deps.there!.out?.(there) !== true) throw new ContractError("refused", `${there} is one of your environments again, so its session stays on your lists.`);
              await deps.putAway!(go, there);
              return {};
            },
            onError: (err) => deps.log?.(`[sessions] ${p.id} stays on the lists: ${err instanceof Error ? err.message : String(err)}`),
          });
        }
        if (!deps.there.up(v.computer)) throw awayError(v.computer, { out: deps.there.out, there: "this session is there", then: "Delete it when it is back." });
        kept = v.computer;
      }
      const name = (v.title ?? "").trim() || (main ? (v.bot ?? p.id) : p.id);
      /** `why`: it was asked before, and the environment that has the session didn't delete it. */
      const ask = (why?: string): ReturnType<typeof byThePerson<{ later?: string[] }>> => byThePerson(ctx, {
        what: "delete a session", confirm: p.confirm, openCard: deps.openCard,
        card: {
          change: "session-delete",
          title: main && left === undefined ? "Delete this conversation?" : left !== undefined ? "Some of its files couldn't be deleted. Try again?" : why !== undefined ? "The session wasn't deleted. Try again?" : "Delete this session?",
          asks: left !== undefined || why !== undefined ? "Try again?" : main ? "Delete this conversation?" : "Delete a session?",
          ...(left !== undefined || why !== undefined ? {} : { does: `delete ${nameInLine(name) ?? (main ? "this conversation" : "this session")} for good. It can't be undone` }),
          yes: "Delete",
          what: why !== undefined ? why : kept === undefined ? "This deletes it from this environment for good. It can't be undone." : `This deletes it from ${kept}, where it runs, and from this environment for good. It can't be undone.`,
          rows: [
            { label: main ? "The conversation" : "The session", value: name },
            // A title is anyone's to write (a bot's too): the id beside it is the engine's own.
            { label: "Its id", value: p.id },
            ...((n) => (n.length === 0 ? [] : [{ label: n.length === 1 ? "Its side chat" : `Its ${n.length} side chats`, value: n.slice(0, 20).map((s) => (s.title ?? "").trim() || "Side chat").join(", ") }]))(deps.host.sideChats?.(p.id) ?? []),
            { label: "Deleted", value: "its messages, the files staged for it or sent to it, its outputs, its side chats, the side threads and agents it started with their transcripts, and its runtime state and logs" },
            { label: "Stays", value: `${main ? "the bot, its memory and its files; the conversation starts again, empty" : "files it wrote in your folders, and the bot it belongs to"}${others ? `; ${AGENT_KEEPS}` : ""}` },
            ...placedRows(deps, placed.map((s) => s.computer)),
            { label: "Your other environments", value: ONLY_HERE },
          ],
        },
        run: async () => {
          if (kept !== undefined && !goneThere) { await deps.there!.delete(kept, p.id); goneThere = true; }
          if (left !== undefined) await removeWhatIsLeft(filesOf(deps), left.sessions);
          else await deleteSession(deps, p.id);
          const later = deps.placed === undefined || placed.length === 0 ? [] : (await settleThere(deps.home, deps.placed, undefined, deps.log)).filter((c) => placed.some((s) => s.computer === c));
          return later.length === 0 ? {} : { later };
        },
        onError: (err) => {
          if (err instanceof LeftBehind) {
            // Its answer was yes: the person isn't left to think that all of it is gone.
            left = err;
            ask(err.message).catch((again: unknown) => deps.log?.(`[sessions] ${p.id}: what is left of it couldn't be asked about (${again instanceof Error ? again.name : "error"})`));
            return;
          }
          if (kept === undefined || goneThere) return deps.log?.(`[sessions] ${p.id}'s deletion didn't finish (${err instanceof Error ? err.name : "error"}): it is finished at the next start`);
          // Nothing is deleted here before the other environment says it did: the person hears why, on a card that can be answered again.
          const said = err instanceof ContractError && err.code !== "computer_offline" ? err.message.slice(0, 300) : `${kept} couldn't be reached.`;
          deps.log?.(`[sessions] ${p.id} wasn't deleted: ${said}`);
          ask(`${said} Nothing was deleted on this environment. Deleting it removes it from ${kept}, where it runs, and from here for good.`).catch((again: unknown) => deps.log?.(`[sessions] ${p.id}: it couldn't be asked about again (${again instanceof Error ? again.name : "error"})`));
        },
      });
      const res = await ask();
      return res;
    }),
  };
}
