// The text reviewed in MOSS Code's window is exactly what the engine hands to the model as the page's.
export interface PageQuestion { text: string; maxTokens: number }

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function pageQuestion(params: unknown): PageQuestion | undefined {
  if (!object(params) || !Array.isArray(params.messages) || !params.messages.length || params.messages.length > 16) return;
  if (params.tools !== undefined || params.toolChoice !== undefined || (params.includeContext !== undefined && params.includeContext !== "none")) return;
  const max = params.maxTokens;
  if (typeof max !== "number" || !Number.isSafeInteger(max) || max <= 0) return;
  const lines: string[] = [];
  if (params.systemPrompt !== undefined) {
    if (typeof params.systemPrompt !== "string") return;
    lines.push(params.systemPrompt);
  }
  for (const message of params.messages) {
    if (!object(message) || (message.role !== "user" && message.role !== "assistant")) return;
    const blocks = Array.isArray(message.content) ? message.content : [message.content];
    if (!blocks.length || blocks.length > 16) return;
    for (const block of blocks) {
      if (!object(block) || block.type !== "text" || typeof block.text !== "string") return;
      lines.push(block.text);
    }
  }
  const text = lines.join("\n\n").trim();
  if (!text || text.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return;
  return { text, maxTokens: Math.min(max, 2048) };
}
