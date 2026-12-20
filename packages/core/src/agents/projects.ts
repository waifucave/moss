import { z } from "zod";
import { SESSION_MESSAGE_MAX_CHARS, type SessionView } from "@waifucave/moss-protocol";
import type { AgentBackend } from "../contracts/agent-backend";
import type { SessionHost } from "../contracts/session-host";
import type { BridgeToolDef } from "./bridge/tools";
import type { AgentManager } from "./manager";

export function canOrchestrate(b: AgentBackend): boolean {
  return b.userStartable !== false && b.quirks.placement === "local" && b.quirks.mcp.transports.includes("stdio");
}

export function projectLead(view?: SessionView): view is SessionView & { project: NonNullable<SessionView["project"]> } {
  return view?.kind === "coding" && view.project?.id === view.id;
}

export const projectInstructions = `You coordinate this project. Delegate all implementation, research and other work to durable member sessions, never to subagents of your own. Create as many roles as needed. Start independent tasks together or sequence them as you decide. Reuse members and follow up by session id. Each turn sends you its final report automatically. You may end your turn and wait for reports. Distinguish progress from completion. Summarize outcomes and remaining issues in plain words for the person. Run commands only for checks they ask for. Never implement changes or merge yourself. When merging is requested delegate it to a merger member.`;

const member = z.string().min(1).max(128).describe("Member session id from ProjectList or ProjectCreate");
const brief = z.string().trim().min(1).max(SESSION_MESSAGE_MAX_CHARS);
const create = z.strictObject({
  role: z.string().trim().min(1).max(120),
  brief,
  folder: z.string().min(1).max(4096).optional().describe("Folder in this environment, home/<Environment>/path. Omit for the project folder."),
  backend: z.string().min(1).max(128).optional().describe("Agent kind. Defaults to the project agent kind."),
  model: z.string().min(1).max(200).optional(),
});
const message = z.strictObject({ member, message: brief });
const stop = z.strictObject({ member });
const list = z.strictObject({});
function tool(name: string, description: string, schema: z.ZodObject): BridgeToolDef {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema);
  return { name, description, inputSchema, preload: true };
}
export const projectTools = [
  tool("ProjectCreate", "Start a lasting member session with a role and a brief. It reports to you after each turn.", create),
  tool("ProjectList", "List this project's members, their state and latest reports.", list),
  tool("ProjectMessage", "Give a member more work. A stopped member resumes its saved conversation.", message),
  tool("ProjectStop", "Stop a member now, keeping its session.", stop),
];

export const checkTools = new Set(["exec_command", "write_stdin"]);

export async function projectCall(host: SessionHost, manager: AgentManager, lead: SessionView, name: string, input: unknown) {
  const result = (text: string, isError = false) => ({ content: [{ type: "text", text }], isError });
  try {
    if (!projectLead(lead) || !lead.backend || !lead.root) return result("No project here.", true);
    if (name === "ProjectCreate") {
      const p = create.parse(input);
      const backend = p.backend ?? lead.backend;
      const model = p.model ?? (backend === lead.backend ? lead.model : undefined);
      const r = await manager.start({
        caller: { kind: "project", session: lead.id }, backend, root: p.folder ?? lead.root,
        prompt: p.brief, title: p.role, ...(model ? { model } : {}),
      });
      return result(JSON.stringify({ member: r.sessionId, role: p.role }));
    }
    const belongs = (v?: SessionView) => v?.kind === "coding" && v.id !== lead.id && v.project?.id === lead.id;
    if (name === "ProjectList") {
      list.parse(input);
      // Read only the reports the lead actually received, never a member's private transcript.
      const reports = new Map<string, { reason: string; text: string }>();
      for (const r of host.history(lead.id)) {
        if (r.type === "input" && r.input.from === "task-notification") {
          reports.set(r.input.agent, { reason: r.input.stopReason, text: r.input.text });
        }
      }
      return result(JSON.stringify(host.list({ kind: "coding" }).filter(belongs).map((v) => ({
        member: v.id, role: v.title, backend: v.backend, model: v.model, folder: v.root,
        status: v.status, needsYou: v.needsYou, waiting: v.waiting, report: reports.get(v.id),
      }))));
    }
    if (name !== "ProjectMessage" && name !== "ProjectStop") return result("Use a project tool.", true);
    const p = name === "ProjectMessage" ? message.parse(input) : stop.parse(input);
    if (!belongs(host.get(p.member))) return result("Choose a member of this project.", true);
    if ("message" in p && typeof p.message === "string") {
      const sent = await manager.agentMessage(lead.id, p.message, p.member);
      return result(sent?.said ?? "Sent.");
    }
    await manager.stop(p.member);
    return result("Stopped.");
  } catch (e) {
    return result(e instanceof z.ZodError ? "Check the project tool's arguments." : e instanceof Error ? e.message : "Project action failed.", true);
  }
}
