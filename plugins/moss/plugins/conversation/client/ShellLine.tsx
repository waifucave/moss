// A command an agent wrote in a block of its own, marked as shell: beside Copy stands Run, and one press runs exactly the line that shows, in a
// terminal of the session (`terminal.runLine`: the app proves the press, the engine looks the line up in the reply). While it runs, and after, what
// it says last stands below, with the way to its terminal. Nothing here runs anything by itself: a block drawn, scrolled or loaded again only shows.
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import { lastLines, screenOf, type TerminalChunk, waitsForPerson } from "@waifucave/moss-plugin-sdk/terminal-screen";
import { WINDOWS_MARKS } from "@waifucave/moss-plugin-sdk/shell-line";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { IconPlay, IconPrompt } from "./icons";
import { CopyButton } from "./parts";
import { S } from "./strings";
import type { ConversationActions, RanLine } from "./types";

/** The reply a block stands in, where its commands can be run. */
export const ReplyLines = createContext<{ seq: number; ran: readonly RanLine[] | undefined; /** Windows' own shells run there. */ windows?: boolean; environment?: string; actions: ConversationActions } | undefined>(undefined);

/** How many of the terminal's last lines stand below a block. */
const LINES = 8;
/** Pieces that come close together are drawn as one. */
const DRAW_MS = 80;
/** How long a program is quiet before it is said to wait for the person. */
export const QUIET_MS = 1_200;

/** Where a terminal starts anew: run again, or cleared by a program. */
const CLEARED = "\u001b[2J";

/** What it says, without the line that stands above it already. */
function saidBy(raw: string, line: string): string {
  const cleared = raw.lastIndexOf(CLEARED), last = cleared < 0 ? raw : raw.slice(cleared + CLEARED.length), own = `$ ${line}\r\n`;
  return last.startsWith(own) ? last.slice(own.length) : last;
}

function useSaid(tab: string | undefined, running: boolean, line: string, follow: ConversationActions["followTerminal"]): { chunks: TerminalChunk[]; waits: boolean } {
  const [said, setSaid] = useState<{ tab: string; raw: string } | undefined>();
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    if (tab === undefined || follow === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined, latest = "";
    const stop = follow(tab, (raw) => {
      latest = raw;
      timer ??= setTimeout(() => { timer = undefined; setSaid({ tab, raw: latest }); }, DRAW_MS);
    });
    return () => { clearTimeout(timer); stop(); };
  }, [tab, follow]);
  const raw = said !== undefined && said.tab === tab ? said.raw : undefined;
  useEffect(() => {
    setQuiet(false);
    if (!running || raw === undefined) return;
    const timer = setTimeout(() => setQuiet(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [raw, running]);
  const own = raw === undefined ? "" : saidBy(raw, line);
  return { chunks: lastLines(screenOf(own.slice(-20_000)), LINES), waits: running && quiet && waitsForPerson(own) };
}

export function ShellLine({ at, line, language, onCopy, children }: { at: number; line: string; language: string; onCopy?: (text: string) => void | Promise<boolean>; children: ReactNode }) {
  const here = useContext(ReplyLines), reply = here?.windows !== true && WINDOWS_MARKS.includes(language.toLowerCase()) ? undefined : here;
  const tab = reply?.ran?.find((r) => r.line.seq === reply.seq && r.line.at === at);
  // From the press until its terminal is there.
  const [asked, setAsked] = useState(false);
  const [refused, setRefused] = useState<string | undefined>();
  // Its environment can't be reached: this is how it stood, and whether it still runs isn't known.
  const away = tab?.away === true;
  const running = asked || (tab?.running === true && !away);
  const { chunks, waits } = useSaid(tab?.id, tab?.running === true && !away, line, reply?.actions.followTerminal);
  const { onRunLine, onOpenTerminal } = reply?.actions ?? {};
  const run = () => {
    if (running || reply === undefined || onRunLine === undefined) return;
    setAsked(true);
    setRefused(undefined);
    void onRunLine({ seq: reply.seq, at }, line).then(undefined, (err: unknown) => setRefused(err instanceof Error && err.message !== "" ? errorWords(err) : S.lineRefused)).finally(() => setAsked(false));
  };
  const end = tab === undefined || running ? undefined : away && tab.running ? S.lineAway(reply?.environment) : tab.code === 0 ? S.lineEnded : tab.code == null ? S.lineStopped : S.lineFailed(tab.code);
  return (
    <div className="cl-conv-shell">
      <div className="cl-conv-code" data-language={language} data-line data-runs={reply !== undefined || undefined}>
        <div className="cl-conv-code__bar">
          <span className="cl-conv-code__lang"><bdi>{language}</bdi></span>
          <span className="cl-conv-code__acts">
            {reply !== undefined && (
              <button type="button" className="cl-conv-action" data-run={running ? "running" : "rest"} aria-label={running ? S.runningLine : S.runLine} title={running ? S.runningLine : S.runLine} aria-disabled={running || undefined} onClick={run}>
                {running ? <span className="cl-conv-shell__turn" aria-hidden="true" /> : <IconPlay />}
              </button>
            )}
            <CopyButton text={line} label={S.copyCode} onCopy={onCopy} />
          </span>
        </div>
        {children}
      </div>
      {tab !== undefined && (
        <div className="cl-conv-shell__under" data-state={running ? (waits ? "waits" : "runs") : away && tab.running ? "away" : tab.code === 0 ? "ended" : "failed"}>
          <div className="cl-conv-shell__lines">
            {chunks.length > 0 && <pre className="cl-conv-shell__screen" role="group" aria-label={S.lineSays}><code>{chunks.map((c, i) => <span key={i} data-style={c.style}>{c.text}</span>)}</code></pre>}
            <div className="cl-conv-shell__end" role="status">{end}</div>
          </div>
          {onOpenTerminal !== undefined && <button type="button" className="cl-conv-action" aria-label={S.openTerminal} title={S.openTerminal} onClick={() => onOpenTerminal(tab.id)}><IconPrompt /></button>}
        </div>
      )}
      {tab !== undefined && waits && onOpenTerminal !== undefined && <button type="button" className="cl-conv-shell__type" onClick={() => onOpenTerminal(tab.id, true)}>{S.typeInTerminal}</button>}
      {refused !== undefined && <div className="cl-conv-bot__note" role="status">{refused}</div>}
    </div>
  );
}
