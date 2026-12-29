import { z } from "zod";
import { SESSION_MESSAGE_MAX_CHARS, type ProjectDetails, type SessionView } from "@waifucave/moss-protocol";
import type { AgentBackend } from "../contracts/agent-backend";
import type { SessionHost } from "../contracts/session-host";
import type { BridgeToolDef } from "./bridge/tools";
import type { AgentManager } from "./manager";

export function canOrchestrate(b: AgentBackend): boolean {
  return b.userStartable !== false && b.quirks.placement === "local" && ((b as { inProcess?: boolean }).inProcess === true || b.quirks.mcp.transports.includes("stdio"));
}

export function projectLead(view?: SessionView): view is SessionView & { project: NonNullable<SessionView["project"]> } {
  return view?.kind === "coding" && view.project?.id === view.id;
}

/** What the person says about it, as they wrote it. */
function aboutProject(about: ProjectDetails & { name?: string }): string {
  const parts = [
    about.goal ? `What it is for: ${about.goal}` : "",
    about.folders?.length ? `Folders it may use beside the default one (a member can start in each):\n${about.folders.map((f) => `- ${f}`).join("\n")}` : "",
    about.instructions ? `The person's instructions for this project:\n${about.instructions}` : "",
  ].filter((p) => p !== "");
  return parts.length === 0 ? "" : `\n\nThe project${about.name ? ` is called ${JSON.stringify(about.name)}` : ""}.\n\n${parts.join("\n\n")}`;
}

export function projectInstructions(backends: readonly AgentBackend[], root: string, about?: ProjectDetails & { name?: string }): string {
  const kinds = backends.filter((b) => b.userStartable !== false && b.quirks.placement === "local").map((b) => b.id);
  return `You coordinate this project. Use ProjectCreate, ProjectList, ProjectMessage, ProjectStop and ProjectRelease. The default folder is ${JSON.stringify(root)}. Registered agent kinds (may need setup) are ${kinds.join(", ")}. Delegate all implementation, research and other work to durable member sessions, never to subagents of your own. Create as many roles as needed. Start independent tasks together or sequence them as you decide. Reuse members and follow up by session id. When resuming, check ProjectList for missed reports. Each turn sends you its final report automatically. You may end your turn and wait for reports. Tell the person when a member fails, stops, cannot be reached, or needs approval. Name the member and what needs attention. Only the person reviews approval cards in that member. Distinguish progress from completion. Summarize outcomes and remaining issues in plain words for the person. Run commands only for checks they ask for. Never implement changes or merge yourself. When merging is requested delegate it to a merger member.${about === undefined ? "" : aboutProject(about)}`;
}

const member = z.string().min(1).max(128).describe("Member session id from ProjectList or ProjectCreate");
const brief = z.string().trim().min(1).max(SESSION_MESSAGE_MAX_CHARS);
const create = z.strictObject({
  role: z.string().trim().min(1).max(120),
  brief,
  folder: z.string().min(1).max(4096).optional().describe("Folder on this or a paired environment, home/<Environment>/path. Omit to use the main agent's folder."),
  backend: z.string().min(1).max(128).optional().describe("Agent kind. Defaults to the project agent kind."),
  model: z.string().min(1).max(200).optional(),
});
const message = z.strictObject({ member: member.optional().describe("Member session id. Omit to give it to every member that isn't archived."), message: brief });
const stop = z.strictObject({ member });
const release = z.strictObject({ member });
const list = z.strictObject({ member: member.optional() });
function tool(name: string, description: string, schema: z.ZodObject): BridgeToolDef {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema);
  return { name, description, inputSchema, preload: true };
}
export const projectTools = [
  tool("ProjectCreate", "Start a lasting member session with a role and a brief. It reports to you after each turn.", create),
  tool("ProjectList", "List members with state and latest report previews. Supply a member id for its full delivered report.", list),
  tool("ProjectMessage", "Give a member more work, or without a member id every member. A stopped member resumes its saved conversation.", message),
  tool("ProjectStop", "Stop a member now, keeping its session.", stop),
  tool("ProjectRelease", "Let a member go: it keeps its folder and conversation, goes on by itself and reports no more. Only when the person asked for it.", release),
];

export const checkTools = new Set(["exec_command", "write_stdin"]);

function latest(host: SessionHost, lead: string, member: string, full: boolean) {
  const report = host.projectReport?.(lead, member);
  return !full && report && report.text.length > 500 ? { ...report, text: report.text.slice(0, 500), truncated: true } : report;
}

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
      const { member } = list.parse(input);
      if (member !== undefined && !belongs(host.get(member))) return result("Choose a member of this project.", true);
      return result(JSON.stringify(host.list({ kind: "coding" }).filter((v) => belongs(v) && (!member || v.id === member)).map((v) => ({
        member: v.id, role: v.title, backend: v.backend, model: v.model, folder: v.root,
        environment: v.computer, status: v.status, failure: v.failure, needsYou: v.needsYou, waiting: v.waiting, report: latest(host, lead.id, v.id, !!member),
      }))));
    }
    if (name !== "ProjectMessage" && name !== "ProjectStop" && name !== "ProjectRelease") return result("Use a project tool.", true);
    if (name === "ProjectMessage") {
      const p = message.parse(input);
      if (p.member === undefined) {
        const all = host.list({ kind: "coding" }).filter((v) => belongs(v) && !v.archived);
        if (all.length === 0) return result("This project has no members yet.", true);
        const said = await Promise.all(all.map((v) => manager.agentMessage(lead.id, p.message, v.id).then((r) => ({ member: v.id, sent: r?.said ?? "Sent." }), (err: unknown) => ({ member: v.id, notSent: err instanceof Error ? err.message : "failed" }))));
        return result(JSON.stringify(said), said.every((x) => "notSent" in x));
      }
    }
    const p = name === "ProjectMessage" ? message.required({ member: true }).parse(input) : name === "ProjectRelease" ? release.parse(input) : stop.parse(input);
    if (!belongs(host.get(p.member))) return result("Choose a member of this project.", true);
    if ("message" in p && typeof p.message === "string") {
      const sent = await manager.agentMessage(lead.id, p.message, p.member);
      return result(sent?.said ?? "Sent.");
    }
    if (name === "ProjectRelease") {
      if (host.setProject === undefined || host.keptHere?.(p.member) !== true) return result(`That member is kept on ${host.get(p.member)?.computer ?? "another environment"}. The person can take it out of the project.`, true);
      host.setProject(p.member, undefined);
      return result("Released.");
    }
    const { hadEnded } = await manager.stop(p.member);
    return result(hadEnded ? "It had already ended, so there was nothing to stop." : "Stopped.");
  } catch (e) {
    return result(e instanceof z.ZodError ? "Check the project tool's arguments." : e instanceof Error ? e.message : "Project action failed.", true);
  }
}
