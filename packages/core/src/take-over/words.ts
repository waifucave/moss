// Another agent's permission rules as a person says them. A rule in no form known here is shown as it is written.
const quoted = (s: string): string => `\u201c${s}\u201d`;

/** A command, or how one begins: `git push *`, `git push:*`, `npm test`. */
export function commandWords(pattern: string): string {
  const p = pattern.trim();
  if (p === "" || p === "*") return "every command";
  const start = /^([^*]+?)(?::\*|\s+\*)$/.exec(p)?.[1];
  if (start !== undefined) return `commands that begin with ${quoted(start)}`;
  return p.includes("*") ? `commands like ${quoted(p)}` : `the command ${quoted(p)}`;
}

const BARE: Readonly<Record<string, string>> = {
  bash: "every command", shell: "every command", powershell: "every command", read: "reading files", edit: "changing files", write: "writing files", webfetch: "opening web pages", websearch: "searching the web",
  agent: "starting other agents", task: "starting other agents", skill: "using skills",
};

/** `Bash(git push *)`, `Read(./.env)`, `mcp__issues__delete`. */
export function ruleWords(rule: string): string {
  const mcp = /^mcp__(.+?)(?:__(.+))?$/.exec(rule);
  if (mcp !== null) return mcp[2] === undefined || mcp[2] === "*" ? `every tool of the connector ${mcp[1]}` : `the tool ${mcp[2]} of the connector ${mcp[1]}`;
  const m = /^(\w+)(?:\(([\s\S]*)\))?$/.exec(rule);
  return m === null ? rule : actionWords(m[1]!, m[2]) ?? rule;
}

/** What is done, and to what; undefined for an action that has no words here. */
export function actionWords(action: string, to?: string): string | undefined {
  const a = action.toLowerCase(), bare = Object.hasOwn(BARE, a) ? BARE[a] : undefined;
  if (bare === undefined || to === undefined || to === "" || to === "*") return bare;
  switch (a) {
    case "bash": case "shell": case "powershell": return commandWords(to);
    case "read": return `reading ${to}`;
    case "edit": return `changing ${to}`;
    case "write": return `writing ${to}`;
    case "webfetch": return `web pages of ${to.replace(/^domain:/, "")}`;
    case "websearch": return `searching the web for ${to}`;
    case "skill": return `the skill ${to}`;
    default: return `the agent ${to}`;
  }
}
