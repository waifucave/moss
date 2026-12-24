import type { MessageContext } from "../context";
import { END_PHRASE, endOfItem } from "../agent-end";
import { formatDuration } from "../format";
import { MarkdownText } from "../Markdown";
import { S } from "../strings";
import type { TaskNotificationItem } from "../types";
import { DeliveryMark } from "./DeliveryMark";
import { Folded } from "./Folded";

/** A background agent or command finished: one quiet row that opens to its final report, and where its whole
 *  transcript is (spec §9.3). */
export function TaskNotification({ item, ctx }: { item: TaskNotificationItem; ctx: MessageContext }) {
  const { task } = item;
  const facts: string[] = [];
  if (task.computer) facts.push(S.toolOnComputer(task.computer));
  if (item.durationMs !== undefined && task.kind === "command") facts.push(formatDuration(item.durationMs));
  if (task.kind === "command" && typeof task.exitCode === "number") facts.push(S.taskExitCode(task.exitCode));
  if (task.kind === "agent" && task.backend) facts.unshift(task.backend);
  const title = task.kind === "agent" ? `${S.agentEnds} ${END_PHRASE[endOfItem(item)]}` : S.taskCommandStatus[item.status];
  const openAgent = task.kind === "agent" ? ctx.actions.onOpenAgent : undefined;
  const openFile = ctx.actions.onOpenFile;
  const foot = (
    <>
      {item.transcriptPath && openFile && (
        <button type="button" className="cl-conv-link-button" onClick={() => openFile(item.transcriptPath ?? "")} title={item.transcriptPath}>
          {S.taskOpenTranscript}
        </button>
      )}
    </>
  );
  return (
    <section className="cl-conv-report" data-kind="task-notification" data-status={item.status}>
      <Folded title={title} foot={foot} {...(task.kind === "agent" ? { name: { text: task.name, ...(openAgent ? { onOpen: () => openAgent(task.agentId) } : {}) } } : {})} {...(task.kind === "agent" && item.durationMs !== undefined ? { after: S.took(formatDuration(item.durationMs)) } : {})} {...(facts.length > 0 ? { facts: facts.join(" · ") } : {})}>
        {task.kind === "command" && <code className="cl-conv-event__command">{task.command}</code>}
        {item.report && (
          <div className="cl-conv-md">
            <MarkdownText text={item.report} onOpenLink={ctx.actions.onOpenLink} onOpenFile={ctx.actions.onOpenFile} onCopy={ctx.actions.onCopy} />
          </div>
        )}
      </Folded>
      <DeliveryMark delivery={item.delivery} />
    </section>
  );
}
