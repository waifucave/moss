// The names of the tools MOSS itself serves on the bridge, whichever session has which of them. A plugin's or a connector's tool never has one
// of these: its name there holds its server's (`plugin-reach.ts`).
import { GET_FILE_TOOL } from "../../sessions/get-file-tool";
import { PANEL } from "./panel";
import { ROUTINES } from "./routines";
import { SESSIONS } from "./sessions";
import { ATTACHED_SETTINGS, SETTINGS } from "./settings";
import { TERMINAL } from "./terminal";
import { BRIDGE_OWN_TOOLS, NOTIFY_PERSON, SUGGEST, WRAP_UP } from "./tools";
import { WORKSPACE } from "./workspace";

const NAMES: ReadonlySet<string> = new Set([...[...BRIDGE_OWN_TOOLS, NOTIFY_PERSON, WRAP_UP, SUGGEST, TERMINAL, PANEL, SESSIONS, WORKSPACE, SETTINGS, ATTACHED_SETTINGS, ...ROUTINES].map((t) => t.name), GET_FILE_TOOL]);

export const isMossBridgeTool = (name: string): boolean => NAMES.has(name);
