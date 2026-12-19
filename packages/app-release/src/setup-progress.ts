// Only the app's place in the guide lives here. Credentials, model, levels, devices and
// dismissal always come from the engine. A checkpoint never authorizes an action.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const steps = ["welcome", "source", "providers", "model", "sandbox", "level", "done", "face", "relay", "join", "inherit", "finished"] as const;
export type Checkpoint = typeof steps[number];
function valid(step: unknown): step is Checkpoint {
  return typeof step === "string" && steps.some(value => value === step);
}

export function setupProgress(home: string, app: "moss" | "code") {
  const file = (id: string) => join(home, "setup-" + id + ".step");
  const read = (id: string) => {
    try {
      const value = readFileSync(file(id), "utf8");
      return valid(value) ? value : undefined;
    } catch { return undefined; }
  };
  let current = read(app);
  const sibling = app === "moss" ? "code" : "moss";
  // A pre-Daybreak installation has no checkpoint. Only infer the other app on
  // a genuinely new installation, before this client writes its install record.
  const secondInstall = !existsSync(join(home, "apps", app + ".json")) && existsSync(join(home, "apps", sibling + ".json"));
  const shared = read(sibling) === "finished" || secondInstall;
  return {
    get current() { return current; },
    get shared() { return shared && (current === undefined || current === "inherit"); },
    save(step: unknown) {
      if (!valid(step) || step === current) return;
      current = step;
      try { writeFileSync(file(app), step, { mode: 0o600 }); }
      catch { /* The guide can still use the live engine state in a read-only home. */ }
    },
  };
}
