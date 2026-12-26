// How an environment is named to a model, and how a model names one: `Studio (3f9a21c4)`, its name and its environment_id, in every list, report and
// answer; and either of the two (or both as they were shown) wherever a tool takes one. The one matching is `matchEnvironment`: what fits two is
// refused, never guessed. In memory.
import type { PhoneEnvironment } from "./route";
import { environmentIdOf } from "./computer-tools";
import { environmentNameIn } from "./run-tool";
import type { TreeDirectory } from "./tree";

export interface EnvironmentNames {
  /** `Studio (3f9a21c4)`; the name alone where no device is known. */
  said(name: string): string;
  /** The name of the environment a call names by its id or name; one nobody has is given back as it was written. */
  nameOf(given: string): { name: string } | { refused: string };
}

/** The names as they are, where nothing knows the devices (a test's, an engine alone). */
export const PLAIN_ENVIRONMENTS: EnvironmentNames = { said: (name) => name, nameOf: (given) => ({ name: given }) };

export function environmentNames(tree: { directory: Pick<TreeDirectory, "self" | "get">; names(): readonly string[]; phones?(): readonly PhoneEnvironment[] }): EnvironmentNames {
  return {
    said: (name) => {
      const c = tree.directory.get(name), phone = c === undefined ? tree.phones?.().find((p) => p.name === name) : undefined;
      const device = c?.device ?? phone?.device;
      return device === undefined ? name : `${c?.name ?? name} (${environmentIdOf({ name, device })})`;
    },
    nameOf: (given) => environmentNameIn(tree, given.trim()),
  };
}

/** What is told of the agent a message or report is from: its title and where it runs. */
export function aboutSession(v: { title?: string; computer?: string } | undefined, environments: EnvironmentNames | undefined): { title?: string; environment?: string } | undefined {
  return v === undefined ? undefined : { ...(v.title === undefined ? {} : { title: v.title }), ...(v.computer ? { environment: (environments ?? PLAIN_ENVIRONMENTS).said(v.computer) } : {}) };
}

/** The field a tool names an environment in, and what it was called before (a conversation from then still writes it so). */
export function environmentOf(input: Record<string, unknown>): string | undefined {
  for (const k of ["environment_id", "environment", "computer"]) {
    const v = input[k];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return undefined;
}
