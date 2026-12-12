// The bot's rigging and posing tools (`scene_rig`, `scene_pose`, `scene_pose_reset`): like the mesh tools they act through the open
// panel, which holds the model's objects and runs the solver; with no panel open the caller is told so plainly and nothing changes.
import type { Scope } from "../shared/contract";
import type { ToolDef, ToolResult } from "./mcp";
import type { MeshDeps } from "./mesh-tools";

export const NO_PANEL_POSE = "Open the 3D panel to let me rig or pose a figure: nothing answered, so nothing was changed. (Open it from the panel buttons beside this session, then ask again.)";
export const POSE_TOOLS: readonly ToolDef[] = [];
export const isPoseTool = (name: string): boolean => POSE_TOOLS.some((t) => t.name === name);
export async function runPoseTool(_name: string, _args: unknown, _scope: Scope, _d: MeshDeps): Promise<ToolResult> {
  throw new Error("the pose tools are not built yet");
}
