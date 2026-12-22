import { AppView, ToolIcon, hasToolMotion, toolIcon, type ToolIconName } from "@waifucave/moss-plugin-sdk/ui";
import { useId, useRef, useState, type ReactNode } from "react";
import { useDropWhole } from "../drop-whole";
import type { MessageContext, MessageSpotProps } from "../context";
import { clip, firstLine, hostOf } from "../format";
import { IconChevron } from "../icons";
import { StatusGlyph } from "../parts";
import { Elapsed, RunningDots } from "../Running";
import { Link } from "../Link";
import { safeAsset } from "../links";
import { S } from "../strings";
import { ToolResult, shortPath, writeVerb } from "../result";
import { isOwnTool, runStatus, scriptAction, sharedComputer, shortenPaths, splitPluginTool, titleFor, toolSentence, toolWords } from "../tool-phrases";
import type { ToolCall, ToolRunItem } from "../types";

/** Bounds on what one output block DRAWS (the core already capped what it stores). */
export const MAX_OUTPUT_LINES = 16;
export const MAX_OUTPUT_CHARACTERS = 4000;
/** The longest failure line a collapsed run shows. */
export const MAX_FAILURE_SUMMARY = 140;

const FILE_TOOLS = new Set(["Read", "Write", "Edit"]);

/** The `tool` key's props: the spot's `{ bot, session, item, ctx }`, where `item` is the run, plus the
 *  view's own open state. */
export interface ToolRunProps extends MessageSpotProps<ToolRunItem> {
  expanded: boolean;
  onToggle: () => void;
  /** The `tool.result` spot (keyed by tool name): a replacement for one call's result, or `undefined` to draw the
   *  default, which it is handed (`standard`) to fall back on. */
  renderResult?: (call: ToolCall, standard: ReactNode) => ReactNode | undefined;
}

export function outputPreview(output: string): { text: string; moreLines: number; cut: boolean } {
  const lines = output.split("\n");
  const moreLines = Math.max(0, lines.length - MAX_OUTPUT_LINES);
  let text = moreLines > 0 ? lines.slice(0, MAX_OUTPUT_LINES).join("\n") : output;
  const cut = text.length > MAX_OUTPUT_CHARACTERS;
  if (cut) text = text.slice(0, MAX_OUTPUT_CHARACTERS);
  return { text, moreLines, cut };
}

/** The tool as a theme can name it in CSS: `data-tool="write"`, `"bash"`, `"websearch"`; a plugin's tool by its own name.
 *  A run of one kind carries that kind (Write, Edit and the like read as `write`), a mixed run `"mixed"`. */
export function toolKind(name: string): string {
  const plugin = splitPluginTool(name);
  return (plugin ? plugin.tool : name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "tool";
}
function runKind(calls: readonly ToolCall[]): string {
  // Edits of files read as one kind: a Write and an Edit in a run are file work.
  const kinds = new Set(calls.map((c) => { const k = toolKind(c.name); return k === "edit" || k === "multiedit" || k === "notebookedit" ? "write" : k; }));
  return kinds.size === 1 ? [...kinds][0]! : "mixed";
}

// In a mixed run, follow the active call. An expanded script can include calls from several tool sets.
function runIcon(calls: readonly ToolCall[]): ToolIconName {
  const active = calls.find(c => c.status === "running");
  if (active) {
    const child = active.children?.find(c => c.status === "running");
    return toolIcon(child?.name ?? active.name);
  }
  const names = new Set(calls.map(c => toolIcon(c.name)));
  // Looking up a command and then using it is one operation in the collapsed
  // transcript. Keep the lookup's own drawing in its expanded row.
  const actions = [...names].filter(name => name !== "glossary" && name !== "tool-search");
  if (actions.length === 1) return actions[0]!;
  return names.size === 1 ? [...names][0]! : "tools";
}

function RunMark({ name, status, row = false }: { name: ToolIconName; status: ToolCall["status"]; row?: boolean }) {
  const moving = status === "running" && hasToolMotion(name);
  return (
    <>
      <span className={row ? "cl-conv-call__icon" : "cl-conv-tools__icon"} data-icon={name}
        {...(moving ? { role: "img", "aria-label": S.toolRunning } : { "aria-hidden": true })}>
        <ToolIcon name={name} running={moving} size={16} className="cl-conv-icon" />
      </span>
      {!moving && <StatusGlyph status={status} />}
    </>
  );
}

/** A one-call run's result in a few words, for a theme that shows the run as a card (`.cl-conv-tools__meta`): its
 *  output's lines once it is done, that it failed or was cut off; nothing while it runs or waits (its mark says so). */
function resultMeta(call: ToolCall): string | undefined {
  if (call.status === "failed") return S.toolFailed;
  if (call.status === "interrupted") return S.toolInterrupted;
  if (call.status !== "succeeded") return undefined;
  const text = (call.output ?? "").replace(/\n+$/, "");
  if (text === "") return undefined;
  return S.toolLines(text.split("\n").length);
}

/** The call's name: a bot's own plugin's tools by words alone, another plugin's with its name after. */
function callName(call: ToolCall, botId: string): string {
  const plugin = splitPluginTool(call.name);
  if (!plugin) return call.name;
  // A row always names the tool as the plugin serves it (its own name, never a title that could pass for MOSS's).
  return isOwnTool(call.name, botId) ? plugin.tool : `${plugin.tool} (${plugin.namespace})`;
}

/** One own-plugin call as a chip: the tool's own one-line answer when it gave one ("Scene: starry night"), else its name in words. */
function chipText(call: ToolCall): string {
  if (call.display && call.status === "succeeded") return `${call.display.label}: ${call.display.value}`;
  const line = call.status === "succeeded" ? (call.output ?? "").trim() : "";
  if (line !== "" && line.length <= 56 && !line.includes("\n") && !line.startsWith("{")) return line.replace(/\.$/, "");
  return toolWords(call.name);
}

function failureSummary(calls: readonly ToolCall[]): string | undefined {
  const failed = calls.find((c) => c.status === "failed");
  if (!failed) return undefined;
  const line = firstLine(failed.output ?? "");
  return line ? clip(line, MAX_FAILURE_SUMMARY) : undefined;
}

/** A changed file's counts, at the end of its row: one press opens the diff, without opening the row. */
function DiffChip({ call, ctx }: { call: ToolCall; ctx: MessageContext }) {
  const diff = call.diff;
  if (!diff) return null;
  const body = (
    <>
      <span className="cl-conv-diff__verb">{writeVerb(call.output) === "created" ? S.resultCreated : S.resultEdited}</span>
      <span className="cl-conv-diff__removed">-{diff.removed}</span>
      <span className="cl-conv-diff__added">+{diff.added}</span>
    </>
  );
  const open = ctx.actions.onOpenDiff;
  return open ? (
    <button type="button" className="cl-conv-diff" onClick={() => open(diff.diffId)} aria-label={S.toolOpenDiff(diff.path)} title={diff.path}>
      {body}
    </button>
  ) : (
    <span className="cl-conv-diff" title={diff.path}>
      {body}
    </span>
  );
}

function Sites({ call, ctx }: { call: ToolCall; ctx: MessageContext }) {
  if (!call.sites?.length) return null;
  return (
    <ul className="cl-conv-sites">
      {call.sites.map((site) => (
        <li key={site.url}>
          <Link className="cl-conv-sites__link" href={site.url} onOpenLink={ctx.actions.onOpenLink} title={site.url}>
            {safeAsset(site.icon) ? <img className="cl-conv-sites__icon" src={safeAsset(site.icon)} alt="" /> : null}
            {hostOf(site.url)}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Output({ call }: { call: ToolCall }) {
  if (call.output === undefined) return null;
  const preview = outputPreview(call.output);
  return (
    <div className="cl-conv-output" data-error={call.status === "failed" || undefined}>
      <pre className="cl-conv-output__text">{preview.text.length > 0 ? preview.text : S.toolNoOutput}</pre>
      {(preview.moreLines > 0 || preview.cut) && (
        <div className="cl-conv-output__more">{preview.cut ? S.toolMoreCharacters : S.toolMoreLines(preview.moreLines)}</div>
      )}
    </div>
  );
}

function CallDetail({ call, ctx }: { call: ToolCall; ctx: MessageContext }) {
  const detail = call.detail;
  const open = ctx.actions.onOpenFile;
  // A file tool's header shows the path the way the result's path line does (`…/auth/session.ts`), the whole path in the tooltip.
  const file = detail !== undefined && FILE_TOOLS.has(call.name);
  if (detail && open && file) {
    return (
      <button type="button" className="cl-conv-call__path" onClick={() => open(detail)} title={detail} aria-label={detail}>
        <bdi>{shortPath(detail)}</bdi>
      </button>
    );
  }
  if (detail === undefined) return null;
  return file ? <span className="cl-conv-call__detail" title={detail}><bdi>{shortPath(detail)}</bdi></span> : <span className="cl-conv-call__detail"><bdi>{detail}</bdi></span>;
}

/** One call in an opened run: its words, and its result once the row is opened. A failed one starts open. */
function CallRow({ call, start, opens, body, under, aside, children }: { call: ToolCall; start: boolean; opens: boolean; body: ReactNode; under: ReactNode; aside: ReactNode; children: ReactNode }) {
  const [picked, setPicked] = useState<boolean | undefined>(undefined);
  const id = useId();
  const open = opens && (picked ?? (start || call.status === "failed"));
  return (
    <li className="cl-conv-call" data-tool={toolKind(call.name)} data-status={call.status} data-open={open || undefined}>
      <div className="cl-conv-call__head">
        {opens ? (
          <button type="button" className="cl-conv-call__toggle" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setPicked(!open)}>
            {children}
            <span className="cl-conv-chevron" aria-hidden="true"><IconChevron /></span>
          </button>
        ) : <span className="cl-conv-call__toggle">{children}</span>}
        {aside}
      </div>
      {open && <div className="cl-conv-call__body" id={id}>{body}</div>}
      {under}
    </li>
  );
}

export function ToolRun({ item, ctx, expanded, onToggle, renderResult }: ToolRunProps) {
  const calls = item.calls;
  const bodyId = useId();
  const status = runStatus(calls);
  const computer = sharedComputer(calls);
  // "on <computer>" drops whole before the run's sentence is cut.
  const summary = useRef<HTMLButtonElement>(null);
  const reviewing = calls.some((c) => c.reviewing);
  const failure = status === "failed" ? failureSummary(calls) : undefined;
  const own = calls.filter((c) => isOwnTool(c.name, ctx.botId));
  const others = calls.filter((c) => !isOwnTool(c.name, ctx.botId));
  const apps = calls.filter((c) => c.app);
  const kind = runIcon(calls);
  const single = others.length === 1 && own.length === 0 ? others[0] : undefined;
  const detail = single && !single.children ? (titleFor(single, ctx.botId) ?? single.detail) : undefined;
  const meta = single ? resultMeta(single) : undefined;
  useDropWhole(summary, ".cl-conv-tools__sentence, .cl-conv-tools__detail", `${toolSentence(others)}|${detail ?? ""}|${computer ?? ""}`);
  // A run of one call has nothing to choose from: opened, it shows the call's result at once.
  const alone = calls.length === 1;
  function action(call: ToolCall, nested = false): ReactNode {
    const drawn = ToolResult({ call, agents: ctx.agents });
    const standard = (
      <>
        {drawn ?? <Output call={call} />}
        {!(drawn && toolKind(call.name) === "websearch") && <Sites call={call} ctx={ctx} />}
      </>
    );
    const custom = renderResult?.(call, standard);
    return (
      <CallRow key={call.callId} call={call} start={!nested && alone} opens={custom !== undefined || drawn != null || call.output !== undefined || (call.sites?.length ?? 0) > 0}
        body={custom === undefined ? standard : <div className="cl-conv-call__custom">{custom}</div>}
        under={call.children && <ol className="cl-conv-tools__calls cl-conv-call__children">{call.children.map((c) => action(c, true))}</ol>}
        aside={<>
          <CallDetail call={call} ctx={ctx} />
          <DiffChip call={call} ctx={ctx} />
          {call.computer && !computer && <span className="cl-conv-call__computer">{S.toolOnComputer(call.computer)}</span>}
          {call.reviewing && <span className="cl-conv-tools__reviewing">{S.toolReviewing}</span>}
        </>}
      >
          <RunMark name={toolIcon(call.name)} status={call.status} row />
          <span className="cl-conv-call__name" title={callName(call, ctx.botId)}>{nested ? toolSentence([scriptAction(call)]) : shortenPaths(callName(call, ctx.botId))}</span>
          {titleFor(call, ctx.botId) ? <span className="cl-conv-call__detail"><bdi>{titleFor(call, ctx.botId)}</bdi></span> : null}
      </CallRow>
    );
  }
  return (
    <div className="cl-conv-tools" data-kind="tool" data-tool={runKind(calls)} data-status={status} data-open={expanded || undefined}>
      <button
        type="button"
        ref={summary}
        className="cl-conv-tools__summary"
        aria-expanded={expanded}
        aria-controls={expanded ? bodyId : undefined}
        title={expanded ? S.toolHideDetails : S.toolShowDetails}
        onClick={onToggle}
      >
        {status === "running" && <RunningDots />}
        <RunMark name={kind} status={status} />
        {others.length > 0 && <span className="cl-conv-tools__sentence" title={toolSentence(others, true)}>{toolSentence(others)}</span>}
        {detail !== undefined && detail !== "" && <span className="cl-conv-tools__detail"><bdi>{detail}</bdi></span>}
        {meta !== undefined && <span className="cl-conv-tools__meta"><bdi>{meta}</bdi></span>}
        {own.length > 0 && (
          <span className="cl-conv-tools__chips">
            {own.map((c) => (
              <span key={c.callId} className="cl-conv-chip" data-tool={toolKind(c.name)} data-kind={c.display?.kind} data-status={c.status} title={titleFor(c, ctx.botId)}>
                {calls.length > 1 && <ToolIcon name={toolIcon(c.name)} size={14} className="cl-conv-icon" running={false} />}
                {c.display?.swatch && /^#[0-9A-Fa-f]{6}$/.test(c.display.swatch) ? <span className="cl-conv-chip__swatch" aria-hidden="true" style={{ background: c.display.swatch }} /> : null}
                <bdi>{chipText(c)}</bdi>
              </span>
            ))}
          </span>
        )}
        {computer && <span className="cl-conv-tools__computer" data-drop-order="1" title={S.toolOnComputer(computer)}>{S.toolOnComputer(computer)}</span>}
        {reviewing && <span className="cl-conv-tools__reviewing">{S.toolReviewing}</span>}
        {status === "running" && item.since !== undefined && <Elapsed key={item.since} since={item.since} now={ctx.now} />}
        <span className="cl-conv-chevron" aria-hidden="true">
          <IconChevron />
        </span>
      </button>
      {!expanded && failure && <div className="cl-conv-tools__failure">{failure}</div>}
      {expanded && (
        <ol className="cl-conv-tools__calls" id={bodyId}>
          {calls.map((call) => action(call))}
        </ol>
      )}
      {apps.map((call) => (
        <div key={call.callId} className="cl-conv-app">
          <AppView call={{ session: ctx.session, callId: call.callId }} />
        </div>
      ))}
    </div>
  );
}
