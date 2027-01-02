import { ToolIcon, hasToolMotion, toolIcon, type ToolIconName } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useDropWhole } from "../drop-whole";
import type { MessageContext, MessageSpotProps } from "../context";
import { hostOf } from "../format";
import { IconChevron } from "../icons";
import { StatusGlyph } from "../parts";
import { Elapsed, RunningDots } from "../Running";
import { Link } from "../Link";
import { safeAsset } from "../links";
import { S } from "../strings";
import { countsOf, madeBy, editedFiles } from "../edits";
import { AppPage } from "./AppPage";
import { Counts } from "./EditsBox";
import { ToolResult, shortPath, writeVerb } from "../result";
import { bridgeLabel, callWords, computerUse, connectorName, foldedPurpose, isOwnTool, ownBridgeTool, pluginStep, runStatus, runSteps, scriptAction, sharedComputer, shortenPaths, splitPluginTool, titleFor, saidOutput, toolSentence, toolWords, sendsAgent } from "../tool-phrases";
import type { ToolCall, ToolRunItem } from "../types";
import { isRaw, labelled } from "../work-labels";

/** Bounds on what one output block DRAWS (the core already capped what it stores). */
export const MAX_OUTPUT_LINES = 16;
export const MAX_OUTPUT_CHARACTERS = 4000;
/** The most pictures a folded run's row shows, the newest (the owner's picture of 2026-12-23). */
export const MAX_ROW_PICTURES = 2;

const FILE_TOOLS = new Set(["Read", "Write", "Edit"]);

/** The `tool` key's props: the spot's `{ bot, session, item, ctx }`, where `item` is the run, plus the
 *  view's own open state. */
export interface ToolRunProps extends MessageSpotProps<ToolRunItem> {
  expanded: boolean;
  onToggle: () => void;
  /** The `tool.result` spot (keyed by tool name): a replacement for one call's result, or `undefined` to draw the
   *  default, which it is handed (`standard`) to fall back on. */
  renderResult?: (call: ToolCall, standard: ReactNode) => ReactNode | undefined;
  /** Its line alone, for a whole turn's work (the short view): what it stands for is drawn after it, and that it goes on is said under the
   *  conversation. */
  line?: boolean;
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
  const kinds = new Set(calls.map((c) => { const k = toolKind(c.tool ?? c.name); return k === "edit" || k === "multiedit" || k === "notebookedit" ? "write" : k; }));
  return kinds.size === 1 ? [...kinds][0]! : "mixed";
}

// In a mixed run, follow the active call. An expanded script can include calls from several tool sets.
function runIcon(calls: readonly ToolCall[]): ToolIconName {
  const active = calls.find(c => c.status === "running");
  if (active) {
    const child = active.children?.find(c => c.status === "running");
    return toolIcon(child?.tool ?? child?.name ?? active.tool ?? active.name);
  }
  const names = new Set(calls.map(c => toolIcon(c.tool ?? c.name)));
  // Looking up a command and then using it is one operation in the collapsed
  // transcript. Keep the lookup's own drawing in its expanded row.
  const actions = [...names].filter(name => name !== "glossary" && name !== "tool-search");
  if (actions.length === 1) return actions[0]!;
  return names.size === 1 ? [...names][0]! : "tools";
}

/** The picture of the one connector these calls are of, if it has one. Computer use keeps its sign, which moves while it works. */
function pictureOf(calls: readonly ToolCall[], ctx: MessageContext): string | undefined {
  if (calls.some((c) => computerUse(c.name, {}) !== undefined)) return undefined;
  const names = new Set(calls.map((c) => splitPluginTool(c.name)?.namespace));
  const only = names.size === 1 ? [...names][0] : undefined;
  return only === undefined || ctx.connectors === undefined || !Object.hasOwn(ctx.connectors, only) ? undefined : ctx.connectors[only];
}

function RunMark({ name, status: now, picture, row = false }: { name: ToolIconName; status: ToolCall["status"]; /** A connector's own picture in the drawing's place; the drawing when it doesn't load. */ picture?: string | undefined; row?: boolean }) {
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const own = picture !== undefined && failed !== picture ? picture : undefined;
  // A step whose card waits still runs: the card says what it waits for.
  const status = now === "waiting" ? "running" : now;
  const moving = status === "running" && own === undefined && hasToolMotion(name);
  return (
    <>
      <span className={row ? "cl-conv-call__icon" : "cl-conv-tools__icon"} data-icon={name} data-own={own !== undefined ? "" : undefined}
        {...(moving ? { role: "img", "aria-label": S.toolRunning } : { "aria-hidden": true })}>
        {own !== undefined ? <img className="cl-conv-tools__connector" src={own} alt="" onError={() => setFailed(own)} /> : <ToolIcon name={name} running={moving} size={16} className="cl-conv-icon" />}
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
  const short = bridgeLabel(call.name);
  if (short && call.displayTitle) return pluginStep(call) ?? call.displayTitle;
  if (!plugin) return short ?? call.name;
  if (computerUse(call.name, {}) !== undefined) return S.computerUse;
  // A row always names the tool as the plugin serves it (its own name, never a title that could pass for MOSS's).
  return isOwnTool(call.name, botId) ? short ?? plugin.tool : `${short ?? plugin.tool} (${connectorName(plugin.namespace)})`;
}

/** One own-plugin call as a chip: the tool's own one-line answer when it gave one ("Scene: starry night"), else its name in words. */
function chipText(call: ToolCall): string {
  if (call.display && call.status === "succeeded") return `${call.display.label}: ${call.display.value}`;
  const line = call.status === "succeeded" ? (call.output ?? "").trim() : "";
  if (line !== "" && line.length <= 56 && !line.includes("\n") && !line.startsWith("{")) return line.replace(/\.$/, "");
  return call.displayTitle ?? toolWords(call.name);
}

/** A changed file's counts, at the end of its row: one press opens the diff, without opening the row. */
function DiffChip({ call, ctx }: { call: ToolCall; ctx: MessageContext }) {
  if (call.edits !== undefined && call.children === undefined) {
    const paths = call.edits.map((e) => e.path);
    const { added, removed } = countsOf(call.edits);
    const open = ctx.actions.onOpenChanges;
    if (added === 0 && removed === 0) return null;
    return open
      ? <button type="button" className="cl-conv-diff" title={S.editView} aria-label={`${S.editView}, ${S.editLines(added, removed)}`} onClick={() => open(paths, paths[0], madeBy([call]))}><Counts added={added} removed={removed} /></button>
      : <span className="cl-conv-diff"><Counts added={added} removed={removed} /></span>;
  }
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
  const preview = outputPreview(saidOutput(call, call.output));
  return (
    <div className="cl-conv-output" data-error={call.status === "failed" || undefined}>
      <pre className="cl-conv-output__text">{preview.text.length > 0 ? preview.text : S.toolNoOutput}</pre>
      {(preview.moreLines > 0 || preview.cut) && (
        <div className="cl-conv-output__more">{preview.cut ? S.toolMoreCharacters : S.toolMoreLines(preview.moreLines)}</div>
      )}
    </div>
  );
}

/** What a call touched: a file tool's path (a press opens it), any other hint as it is. `whole`: the full path, in an opened row whose
 *  words name only the file. */
function CallDetail({ call, ctx, whole = false }: { call: ToolCall; ctx: MessageContext; whole?: boolean }) {
  const detail = call.detail;
  const open = ctx.actions.onOpenFile;
  // A file tool's header shows the path the way the result's path line does (`…/auth/session.ts`), the whole path in the tooltip.
  const file = detail !== undefined && FILE_TOOLS.has(call.tool ?? call.name);
  if (detail && open && file) {
    return (
      <button type="button" className="cl-conv-call__path" onClick={() => open(detail)} title={detail} aria-label={detail}>
        <bdi>{whole ? detail : shortPath(detail)}</bdi>
      </button>
    );
  }
  if (detail === undefined) return null;
  return file ? <span className="cl-conv-call__detail" title={detail}><bdi>{whole ? detail : shortPath(detail)}</bdi></span> : <span className="cl-conv-call__detail"><bdi>{detail}</bdi></span>;
}

/** What a call's row says: what it is for in the agent's own words, or a file tool's verb and its file; else the tool's name with its
 *  title or hint. A run's only call has said that in the row above: its frame is headed by the tool's name. */
function CallWords({ call, ctx, nested, alone }: { call: ToolCall; ctx: MessageContext; nested: boolean; alone: boolean }) {
  const said = alone ? undefined : callWords(call);
  const label = pluginStep(call);
  const title = label === undefined ? titleFor(call, ctx.botId) : undefined;
  const failed = call.status === "failed" && !alone && <span className="cl-conv-call__failed">{S.toolFailed}</span>;
  if (said !== undefined) {
    return (
      <>
        <span className="cl-conv-call__name" title={call.detail}>{said.words}</span>
        {said.file !== undefined && <span className="cl-conv-call__file" title={call.detail}><bdi>{said.file}</bdi></span>}
        {failed}
      </>
    );
  }
  // A coding agent's name for a call can hold the whole path or command: its tool's own name heads it, the rest is its hint.
  // One of MOSS's own is said in words ("Messaged an agent"); under its run's own sentence, by its plain name.
  const own = call.tool === "SendMessage" ? call.tool : ownBridgeTool(call.name);
  const name = call.edits !== undefined && !nested || own !== undefined && !alone ? toolSentence([call]) : label ?? own ?? call.tool ?? callName(call, ctx.botId);
  return (
    <>
      <span className="cl-conv-call__name" title={own ?? callName(call, ctx.botId)}>{nested ? toolSentence([scriptAction(call)]) : shortenPaths(name)}</span>
      {title ? <span className="cl-conv-call__detail"><bdi>{title}</bdi></span> : null}
      {failed}
    </>
  );
}

/** One call in an opened run: its words, and its result once the row is opened. A run's only call has nothing to choose from: its tool's
 *  name heads the frame, and its result shows at once. */
function CallRow({ call, start, first = false, opens, where, body, under, aside, children }: { call: ToolCall; start: boolean; /** Open until the person folds it. */ first?: boolean; opens: boolean; where: ReactNode; body: ReactNode; under: ReactNode; aside: ReactNode; children: ReactNode }) {
  const [picked, setPicked] = useState<boolean | undefined>(undefined);
  const id = useId();
  const open = opens && (start || (picked ?? first));
  return (
    <li className="cl-conv-call" data-tool={toolKind(call.tool ?? call.name)} data-status={call.status} data-open={open || undefined} data-alone={start || undefined}>
      <div className="cl-conv-call__head">
        {opens && !start ? (
          <button type="button" className="cl-conv-call__toggle" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setPicked(!open)}>
            {children}
            <span className="cl-conv-chevron" aria-hidden="true"><IconChevron /></span>
          </button>
        ) : <span className="cl-conv-call__toggle">{children}</span>}
        {aside}
      </div>
      {open && <div className="cl-conv-call__body" id={id}>{where}{body}</div>}
      {under}
    </li>
  );
}

/** The way to what a step's command prints, while it runs. */
function LiveOutput({ task, ctx }: { task: string | undefined; ctx: MessageContext }) {
  return task === undefined ? null : <button type="button" className="cl-conv-tools__live" onClick={() => ctx.onOpenTask!(task)}>{S.viewLiveOutput}</button>;
}

export function ToolRun({ item, ctx, expanded, onToggle, renderResult, line = false }: ToolRunProps) {
  // What the run is counted, named and opened by; a load under way still shows as work going on.
  const steps = runSteps(item.calls);
  // Where a raw command would stand: a run's only step, and each step of an opened one. A folded run of several counts them.
  const raw = line ? "" : (expanded ? steps : steps.length === 1 && !sendsAgent(steps[0]!) ? steps : []).filter(isRaw).map((c) => c.callId).join("\n");
  const want = ctx.stepLabels?.want;
  useEffect(() => (raw === "" ? undefined : want?.(raw.split("\n"))), [raw, want]);
  const calls = steps.map((c) => labelled(c, ctx.stepLabels?.labels));
  const loading = item.calls.some((c) => c.loads === true && (c.status === "running" || c.status === "waiting"));
  const bodyId = useId();
  const status = runStatus(loading ? item.calls : calls);
  // Where a step ran is said only of another environment than the session's own.
  const away = (c: string | undefined) => (c === undefined || c.toLowerCase() === ctx.environment?.toLowerCase() ? undefined : c);
  const computer = away(sharedComputer(calls));
  // "on <computer>" drops whole before the run's sentence is cut.
  const summary = useRef<HTMLButtonElement>(null);
  const reviewing = item.calls.some((c) => c.reviewing), pricing = item.calls.some((c) => c.pricing);
  const failed = calls.filter((c) => c.status === "failed").length;
  const own = calls.filter((c) => isOwnTool(c.name, ctx.botId));
  // A command sent to the background goes on after its call: its step says so while it does, and leads to what it prints.
  const liveOf = (c: ToolCall) => (ctx.onOpenTask === undefined ? undefined : ctx.live?.get(c.callId));
  const said = (c: ToolCall): ToolCall => (liveOf(c) === undefined ? c : { ...c, status: "running" });
  const others = calls.filter((c) => !isOwnTool(c.name, ctx.botId)).map(said);
  const apps = calls.filter((c) => c.app);
  const seen = calls.flatMap((c) => { const url = safeAsset(c.picture?.url); return url === undefined ? [] : [{ id: c.callId, url }]; });
  const kind = runIcon(loading ? item.calls : calls);
  const lines = countsOf(editedFiles(calls));
  const single = others.length === 1 && own.length === 0 ? others[0] : undefined;
  const detail = single && (!single.children || sendsAgent(single)) ? (pluginStep(single) ? single.detail : titleFor(single, ctx.botId) ?? single.detail) : undefined;
  const meta = single ? resultMeta(single) : undefined;
  const purpose = !expanded && !failed ? foldedPurpose(others) : undefined;
  const sentence = toolSentence(others, false, ctx.atWork, ctx.many);
  const tooltip = (purpose ? purpose + " · " : "") + toolSentence(others, true, ctx.atWork, ctx.many);
  useDropWhole(summary, ".cl-conv-tools__sentence, .cl-conv-tools__detail", `${sentence}|${detail ?? ""}|${computer ?? ""}`);
  // A run of one call has nothing to choose from: opened, it shows the call's result at once.
  const alone = calls.length === 1;
  // Of several commands that run, the one that began last; opened, each step has its own.
  const live = expanded && !alone && !line ? undefined : calls.map(liveOf).findLast((t) => t !== undefined);
  // The row of many agents at work leads to them; there is nothing in the call itself to read.
  const toTasks = alone && ctx.many?.call === calls[0]!.callId ? ctx.onOpenTasks : undefined;
  function action(call: ToolCall, nested = false): ReactNode {
    const drawn = ToolResult({ call, agents: ctx.agents, onOpenOutput: ctx.actions.onOpenOutput });
    const picture = safeAsset(call.picture?.url);
    const standard = (
      <>
        {picture !== undefined ? <img className="cl-conv-call__picture" src={picture} alt={call.picture!.name} decoding="async" /> : drawn ?? (call.output === "" && call.edits !== undefined ? null : <Output call={call} />)}
        {!(drawn && toolKind(call.tool ?? call.name) === "websearch") && <Sites call={call} ctx={ctx} />}
      </>
    );
    const custom = renderResult?.(call, standard);
    return (
      <CallRow key={call.callId} call={call} start={!nested && alone} first={ctx.stepsOpen === true} opens={custom !== undefined || picture !== undefined || drawn != null || (call.output !== undefined && (call.output !== "" || call.edits?.length === undefined || call.edits.length < 2)) || (call.sites?.length ?? 0) > 0}
        where={(nested || !alone) && FILE_TOOLS.has(call.tool ?? call.name) && callWords(call) !== undefined ? <CallDetail call={call} ctx={ctx} whole /> : null}
        body={custom === undefined ? standard : <div className="cl-conv-call__custom">{custom}</div>}
        under={call.children && <ol className="cl-conv-tools__calls cl-conv-call__children">{call.children.map((c) => action(c, true))}</ol>}
        aside={<>
          {/* A command shows whole in its own frame, and a file by its name in the row: the hint is for the others, and for the way to the file. Of several files it would name one. */}
          {call.command === undefined && (call.edits?.length ?? 0) < 2 && ((!nested && alone) || callWords(call) === undefined) && <CallDetail call={call} ctx={ctx} />}
          <DiffChip call={call} ctx={ctx} />
          {away(call.computer) && !computer && <span className="cl-conv-call__computer">{S.toolOnComputer(call.computer!)}</span>}
          {!(alone && !nested) && <LiveOutput task={liveOf(call)} ctx={ctx} />}
          {ctx.atWork?.has(call.callId) === true && <span className="cl-conv-tools__working">{S.agentAtWork}</span>}
          {call.reviewing && <span className="cl-conv-tools__reviewing">{S.toolReviewing}</span>}
          {call.pricing && <span className="cl-conv-tools__reviewing">{S.toolPricing}</span>}
        </>}
      >
          <RunMark name={toolIcon(call.tool ?? call.name)} status={call.status} picture={pictureOf([call], ctx)} row />
          <CallWords call={said(call)} ctx={ctx} nested={nested} alone={!nested && alone} />
      </CallRow>
    );
  }
  return (
    <div className="cl-conv-tools" data-kind="tool" data-tool={runKind(calls)} data-status={status} data-open={expanded || undefined}>
      <button
        type="button"
        ref={summary}
        className="cl-conv-tools__summary"
        {...(toTasks ? {} : { "aria-expanded": expanded, "aria-controls": expanded && !line ? bodyId : undefined })}
        title={toTasks ? S.showTasks : expanded ? S.toolHideDetails : purpose ? tooltip : S.toolShowDetails}
        aria-description={purpose}
        onClick={toTasks ?? onToggle}
      >
        {(status === "running" || status === "waiting" || calls.some((c) => ctx.atWork?.has(c.callId) === true)) && !line && <RunningDots />}
        <RunMark name={kind} status={status} picture={pictureOf(calls, ctx)} />
        {others.length > 0 && <span className="cl-conv-tools__sentence" title={tooltip}>{sentence}{failed > 0 && calls.length > 1 && S.toolSomeFailed(failed)}</span>}
        {detail !== undefined && detail !== "" && <span className="cl-conv-tools__detail" title={detail}><bdi>{detail}</bdi></span>}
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
        {pricing && <span className="cl-conv-tools__reviewing">{S.toolPricing}</span>}
        {status === "running" && !line && item.since !== undefined && <Elapsed key={item.since} since={item.since} now={ctx.now} />}
        <Counts added={lines.added} removed={lines.removed} />
        {live === undefined && (
          <span className="cl-conv-chevron" aria-hidden="true">
            <IconChevron />
          </span>
        )}
      </button>
      {live !== undefined && (
        <>
          <LiveOutput task={live} ctx={ctx} />
          <span className="cl-conv-chevron" aria-hidden="true" onClick={onToggle}><IconChevron /></span>
        </>
      )}
      {/* What the run looked at, small, at the row's end: the opened run has each with its path. A press opens it, as the words do. */}
      {!expanded && seen.length > 0 && (
        <span className="cl-conv-tools__pictures" aria-hidden="true" onClick={onToggle}>
          {seen.slice(-MAX_ROW_PICTURES).map((p) => <img key={p.id} src={p.url} alt="" decoding="async" />)}
        </span>
      )}
      {expanded && !line && (
        <ol className="cl-conv-tools__calls" id={bodyId}>
          {calls.map((call) => action(call))}
        </ol>
      )}
      {!line && apps.map((call) => (
        <AppPage key={call.callId} session={ctx.session} callId={call.callId} tool={call.name} />
      ))}
    </div>
  );
}
