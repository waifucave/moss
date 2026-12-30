// What MOSS adds to the script tool's manual (`Options.execManualNote`): how a script works on the person's other environments, with MOSS's
// own tools. A model reads it, so it is English.
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import type { ShellMode } from "../tree/route";
import { runtimeAtLeast, runtimeVersionForGate, SCRIPT_MANUAL_RUNTIME_MIN } from "./versions";

export function scriptWords(shell: ShellMode | undefined, self: string): string {
  const words = shell === "attached"
    ? [
      "Environments: every call runs on the environment you are attached to. No call names an environment in a field. To work on another one, attach first; every call after that, in this script and in later turns, runs there until you attach again:",
      "- list_environments({}): the environments, which are online and which you are attached to.",
      "- attach_environment({environment_id}): attach to one, by name or id. Await it alone, never in a Promise.all with other calls.",
      "- transfer_files({from, to, move?}): copy files between environments, as home/<Environment>/… paths.",
      `On an environment other than ${self}, where this session runs, apply_patch makes all of a patch or none of it. There it returns its summary, and exec_command its output, as plain text, and a failure or a non-zero exit is a throw.`,
    ]
    : ["Environments: No call names an environment in a field." + (shell === undefined ? "" : " A command runs on another one after `cd home/<Environment>/…`, and a file tool where its path home/<Environment>/… is.")];
  // The manual of a runtime before this one names a field and two tools that no session of MOSS has.
  if (!runtimeAtLeast(runtimeVersionForGate(RUNTIME_VERSION), SCRIPT_MANUAL_RUNTIME_MIN)) words.push("The `computer` field and the tools list_computers and attach_computer described above do not exist in this session.");
  return words.join("\n");
}
