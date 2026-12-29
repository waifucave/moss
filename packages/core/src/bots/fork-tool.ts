// `Fork` (spec §6.4, "A task for a copy of itself"; the owner, 2026-12-26): a bot gives a large one-time piece of work to a copy of itself, which knows the conversation
// and works beside it, so that only its report comes into the conversation. The copy has the same tool in its list, as it has every tool of its conversation, and is
// refused it (`runtime-sdk/turn-loop/copied-chat.ts`).
import type { CoreToolDef } from "./tools";
import { isContractError } from "../contracts/common";
import { FORK_NAME, type CopyPoint } from "../runtime-sdk/turn-loop/copied-chat";
import { FORKS_MOST, type BotService } from "./service";

export const FORK_TITLE_MAX = 100;
export const FORK_TASK_MAX = 100_000;

const fail = (text: string): { text: string; isError: true } => ({ text, isError: true });

export function forkToolDef(bots: Pick<BotService, "fork">, sessionId: string): CoreToolDef {
  return {
    name: FORK_NAME,
    description: [
      "Give one task to a copy of yourself. It knows this conversation as it is now and works beside it with your tools, while you go on at once; its report comes to you as a task notification, and nothing",
      "else of its work does. For a large one-time piece of work whose steps aren't needed here: research, many files or pages, a long comparison. Not for a quick look, for what needs the person's answer on",
      `the way, or for coding work (Agent). It can ask through this conversation, but cannot message the person, start an agent or fork again. At most ${FORKS_MOST} at once: ListAgents shows them, SendMessage tells one something more, TaskStop ends one.`,
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Three to six words the person sees, beginning with what is done (Compare the four insurers)." },
        task: { type: "string", description: "What to do, and what you want to read in the report. It knows what was said here; don't repeat it." },
      },
      required: ["title", "task"],
      additionalProperties: false,
    },
    run: async (input: unknown, extra?: { point?: CopyPoint }) => {
      const given = (input ?? {}) as Record<string, unknown>;
      const title = (typeof given["title"] === "string" ? given["title"] : "").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, FORK_TITLE_MAX).toWellFormed();
      const task = typeof given["task"] === "string" ? given["task"].trim() : "";
      if (title === "" || task === "") return fail("Fork needs a title and a task.");
      if (task.length > FORK_TASK_MAX) return fail(`The task is ${task.length} characters; Fork takes at most ${FORK_TASK_MAX}. Put the rest in a file and name it.`);
      try {
        const { session } = await bots.fork(sessionId, { title, text: task, ...(extra?.point === undefined ? {} : { point: extra.point }) });
        return { text: [`Started ${session}. Its report comes to you when it is done.`, `title: ${title}`, "status: running"].join("\n"), isError: false };
      } catch (err) {
        return fail(`Not started: ${err instanceof Error ? err.message : String(err)}${isContractError(err) && err.code !== "refused" ? ` (${err.code})` : ""}.`);
      }
    },
  };
}
