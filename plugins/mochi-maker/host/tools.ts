// The `mochi_*` tools: the shape of Mochi Maker's own MCP server in bridge mode, minus what has no place with an open
// editor (the person opens and saves projects in the panel; MOSS reads and writes their files itself).
import { imageSizeOfBase64 } from "./image-size";
import { NoPanelError, type PanelRelay } from "./relay";
import { MAX_IMAGE_SIDE, isToolName, type PanelReply, type ToolName } from "../shared/protocol";

export interface ToolDef {
  name: ToolName;
  description: string;
  inputSchema: Record<string, unknown>;
  /** How long the call may take once the panel has it. */
  replyMs?: number;
}

export interface ToolResult {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const pose = { type: "object", description: "Parameter values by export ID, set in the editor's pose first (the person sees it move).", additionalProperties: { type: "number" } };
const into = { type: "string", description: "A folder inside the open project's folder to write into (default \"export\"). The project must have been saved to a folder." };

export const TOOLS: readonly ToolDef[] = [
  { name: "mochi_status", description: "The open model in the Mochi Maker panel: its revision, how many transactions it has, the pose and the selection.", inputSchema: obj({}) },
  { name: "mochi_describe", description: "Describe the command layer: every command and operation, one command by name, a search, an object kind's schema, or the error codes.",
    inputSchema: obj({ what: { type: "string", description: "A command or operation name." }, search: { type: "string" }, schema: { type: "string", description: "An object kind, such as artMesh or parameter." }, errorCodes: { type: "boolean" } }) },
  { name: "mochi_query", description: "Read objects of the open model: by kind, filter, fields and paging, or one object by `ref`.",
    inputSchema: obj({ query: { type: "object", description: "Kind, filter, fields, paging, as Mochi Maker's query takes them." }, ref: { type: "string", description: "One object, such as @mesh:EyeL." } }) },
  { name: "mochi_run", description: "Run one transaction on the open model: commands and operations given as data. The person sees it land, their history lists it with you as the author, and they can undo it. While the person is editing it fails with control_held: wait the time it names and run it again.",
    inputSchema: obj({ label: { type: "string" }, commands: { type: "array", items: { type: "object", properties: { name: { type: "string" }, args: { type: "object" } }, required: ["name"] } }, dryRun: { type: "boolean" }, expectRevision: { type: "integer" } }, ["label", "commands"]) },
  { name: "mochi_undo", description: "Undo steps of the open model's history.", inputSchema: obj({ steps: { type: "integer", minimum: 1 } }) },
  { name: "mochi_redo", description: "Redo steps of the open model's history.", inputSchema: obj({ steps: { type: "integer", minimum: 1 } }) },
  { name: "mochi_history", description: "The open model's transactions, with their authors.", inputSchema: obj({}) },
  { name: "mochi_diff", description: "A structural diff between two revisions this editor session has shown.", inputSchema: obj({ from: { type: "integer" }, to: { type: "integer" } }, ["from"]) },
  { name: "mochi_render", description: `A picture of what the editor shows, at most ${MAX_IMAGE_SIDE} px a side, as image content. \`pose\` sets the pose first.`, inputSchema: obj({ pose, maxSide: { type: "integer", minimum: 64, maximum: MAX_IMAGE_SIDE } }) },
  { name: "mochi_sweep", description: `One parameter at up to 16 values as one contact sheet, at most ${MAX_IMAGE_SIDE} px a side. The pose is put back afterwards.`,
    inputSchema: obj({ parameter: { type: "string" }, values: { type: "array", items: { type: "number" }, minItems: 1, maxItems: 16 }, columns: { type: "integer", minimum: 1, maximum: 8 } }, ["parameter", "values"]) },
  { name: "mochi_evaluate", description: "Mochi2D's evaluation of the model in the view, in canvas pixels. `pose` sets the pose first.", inputSchema: obj({ pose }) },
  { name: "mochi_validate", description: "The open model's invariants and lint.", inputSchema: obj({}) },
  { name: "mochi_export", description: "Export the model (the .moc3 set, or only the motions) into a folder inside the open project's folder. Returns the file names and the export report.", replyMs: 600_000,
    inputSchema: obj({ into, motionsOnly: { type: "boolean" } }) },
  { name: "mochi_export_movie", description: "A motion as PNG frames, a WebM or an MP4, written into a folder inside the open project's folder.", replyMs: 900_000,
    inputSchema: obj({ motion: { type: "string" }, format: { type: "string", enum: ["png", "webm", "mp4"] }, width: { type: "integer" }, height: { type: "integer" }, fps: { type: "number" }, background: { type: "string" }, range: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }, into }, ["motion"]) },
];

/** What a tool says in text is cut here, so one call never fills a session. */
export const TEXT_MAX = 200_000;

const text = (value: unknown): string => {
  const raw = typeof value === "string" ? value : JSON.stringify(value ?? null, null, 1) ?? "null";
  return raw.length > TEXT_MAX ? `${raw.slice(0, TEXT_MAX)}\n… (cut: ${raw.length} characters; ask for less with mochi_query's filter and paging)` : raw;
};

const fail = (message: string, extra?: Record<string, unknown>): ToolResult => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: { message, ...extra } }) }] });

/** A panel's reply as an MCP result: text, and an image only if it is a picture the host half can see is no larger than a tool may return. */
export function resultOf(reply: PanelReply): ToolResult {
  if (!reply.ok) return { isError: true, content: [{ type: "text", text: text({ error: reply.error }) }] };
  const content: ToolResult["content"] = [{ type: "text", text: text(reply.value) }];
  for (const image of reply.images ?? []) {
    const size = imageSizeOfBase64(image.data);
    if (size === undefined) return fail("The panel's picture could not be read.");
    if (Math.max(size.width, size.height) > MAX_IMAGE_SIDE) return fail(`The panel's picture is ${size.width} x ${size.height}; at most ${MAX_IMAGE_SIDE} px a side.`);
    content.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  return { content };
}

export async function runTool(name: string, args: unknown, relay: PanelRelay): Promise<ToolResult> {
  if (!isToolName(name)) return fail(`unknown tool: ${name.slice(0, 64)}`);
  const def = TOOLS.find((t) => t.name === name)!;
  const given = args !== null && typeof args === "object" && !Array.isArray(args) ? args : {};
  try {
    return resultOf(await relay.ask(name, given, def.replyMs));
  } catch (err) {
    if (err instanceof NoPanelError) return fail(err.message, { code: "no_panel" });
    return fail(err instanceof Error ? err.message : String(err));
  }
}

export const READ_ONLY_TOOLS = ["mochi_status", "mochi_describe", "mochi_query", "mochi_history", "mochi_diff", "mochi_evaluate", "mochi_validate"] as const;
