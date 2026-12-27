import type { MessageContext } from "../context";
import { formatTime } from "../format";
import { MarkdownText } from "../Markdown";
import { S } from "../strings";
import type { AgentReportItem } from "../types";
import { DeliveryMark } from "./DeliveryMark";
import { Folded } from "./Folded";

/** A message another session sent this one: a background agent's report while it works, or another
 *  bot's message, folded into the turn (spec §6.4, §9.3). Never drawn as the user's: one quiet row that opens. */
export function AgentReport({ item, ctx }: { item: AgentReportItem; ctx: MessageContext }) {
  const { from } = item;
  const role =
    from.kind === "agent"
      ? S.reportAgent(from.backend)
      : from.kind === "bot"
        ? S.reportBot
        : from.kind === "plugin"
          ? S.reportPlugin(from.id)
          : S.reportSession;
  const facts = [role];
  if (from.computer) facts.push(S.toolOnComputer(from.computer));
  facts.push(formatTime(item.at, ctx.format));
  if (item.folded) facts.push(S.reportFolded);
  if (item.app) facts.push(S.reportFromApp);
  const openAgent = from.kind === "agent" || from.kind === "session" ? ctx.actions.onOpenAgent : undefined;
  return (
    <section className="cl-conv-report" data-kind="agent-report" data-from={from.kind}>
      <Folded
        title={from.nested === true ? S.messageFromNested : S.messageFrom[from.kind]}
        name={{ text: from.name, ...(openAgent ? { onOpen: () => openAgent(from.id) } : {}) }}
        {...(item.summary === undefined ? {} : { after: item.summary })}
        facts={facts.join(" · ")}
        {...(ctx.found !== undefined && ctx.found.seq === item.seq ? { found: ctx.found.ask } : {})}
      >
        {from.kind === "plugin" ? (
          // A plugin wrote it, so it shows as the plain text it is, as a plugin's note does.
          <div className="cl-conv-event__plain">{item.text}</div>
        ) : (
          <div className="cl-conv-md">
            <MarkdownText text={item.text} onOpenLink={ctx.actions.onOpenLink} onOpenFile={ctx.actions.onOpenFile} onCopy={ctx.actions.onCopy} />
          </div>
        )}
      </Folded>
      <DeliveryMark delivery={item.delivery} />
    </section>
  );
}
