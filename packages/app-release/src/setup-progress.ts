// Only the app's place in the guide lives here. Credentials, model, levels, devices and
// dismissal always come from the engine. A checkpoint never authorizes an action.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const steps = ["welcome", "providers", "model", "sandbox", "level", "done", "face", "relay", "join", "inherit", "finished"] as const;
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
  return {
    get current() { return current; },
    siblingFinished() { return read(app === "moss" ? "code" : "moss") === "finished"; },
    save(step: unknown) {
      if (!valid(step) || step === current) return;
      current = step;
      try { writeFileSync(file(app), step, { mode: 0o600 }); }
      catch { /* The guide can still use the live engine state in a read-only home. */ }
    },
  };
}
