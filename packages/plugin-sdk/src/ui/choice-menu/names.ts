// The names MOSS Code writes in narrow places: a level's short word, and a model by its name where its listing isn't known.

/** An approval level's name, and the short one for a row with little room. */
export const LEVEL_WORDS: Readonly<Record<string, { label: string; short: string }>> = {
  /** No level of its own on the wire: a session at read-only that plans (`SessionView.planning`). */
  plan: { label: "Plan", short: "Plan" },
  "read-only": { label: "Read only", short: "Read only" },
  ask: { label: "Ask before every action", short: "Ask always" },
  "ask-risky": { label: "Ask before risky actions", short: "Ask if risky" },
  "accept-edits": { label: "Ask before risky actions, edits allowed", short: "Edits allowed" },
  automatic: { label: "Fully automatic", short: "Automatic" },
};

/** A chat's words for the same levels: its commands and the changes in its folder never ask, so what a level decides there is its tools
 *  outside that folder (connectors, plugins, the computer). "Edits allowed" is nothing of its own in a chat. */
export const CHAT_LEVEL_WORDS: typeof LEVEL_WORDS = {
  "read-only": { label: "Read only", short: "Read only" },
  ask: { label: "Ask before every tool", short: "Ask for tools" },
  "ask-risky": { label: "Ask when needed", short: "Ask when needed" },
  "accept-edits": { label: "Ask when needed", short: "Ask when needed" },
  automatic: { label: "Fully automatic", short: "Automatic" },
};

/** `anthropic/claude-opus-5-5` as `Claude Opus 5.5`, `openai/gpt-6-mini` as `GPT-6 Mini`: a model's name read off its id, for one no list names. */
export function modelName(id: string): string {
  const own = id.split("/").pop() || id;
  const words = own.replace(/-(\d{8}|latest)$/, "").replace(/(\d)-(?=\d)/g, "$1.").split(/[-_ ]+/).filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    const name = /^(gpt|glm|r1)$/i.test(w) ? w.toUpperCase() : /^[a-z]/.test(w) && !/^o\d/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w;
    if (/^(GPT|GLM)$/.test(out.at(-1) ?? "") && /^\d/.test(name)) out[out.length - 1] += `-${name}`;
    else out.push(name);
  }
  return out.join(" ") || id;
}
