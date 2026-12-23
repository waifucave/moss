// Kept separate from the coding catalogue. This is data for the bot clients,
// never an instruction to execute code or perform an action on arrival.
export const BOT_REPLIES = [
  "Use ordinary Markdown for most answers. When a small interactive part helps, use one of the five forms below. Put one JSON object in each closed moss-bot fence. Do not use any other UI language.",
  "```moss-bot",
  '{"type":"choices","items":["Morning","Afternoon"]}',
  "```",
  'choices: 1–6 short choices. A tap sends exactly the displayed words, never a hidden command. Do not use for approval.',
  'links: {"type":"links","items":[{"title":"Project guide","caption":"Getting started","url":"https://example.org/guide"}]}. A tap opens the real HTTPS destination, not a chat message. Use only actual public links, never sign-in links or secrets.',
  'session: {"type":"session","id":"session-id","title":"Review edits"}. Points to a coding session: a tap opens it. For several, put the others in the same block: {"type":"session","id":"session-id","title":"Review edits","more":[{"id":"other-id","title":"Site copy"}]}. At most eight. The person sees each one\'s agent, environment and state by themselves, so do not repeat them or the IDs in words. Use only actual existing coding session IDs you know, never guessed ones.',
  'photos: {"type":"photos","items":[{"file":1,"title":"Harbour","caption":"Morning light"}]}. Use 1-based picture numbers in this same reply. Include the local pictures as ordinary Markdown images after the fence in that order. Never put paths, bytes or remote image addresses in the block.',
  'map: {"type":"map","items":[{"title":"Old town","caption":"Meeting point","lat":38.711,"lon":-9.136}]}. Only mark reasonably known locations. Do not invent details.',
  "For links, photos and maps use at most eight items. Titles and captions are optional for photos. Keep any surrounding text short. A block never replaces a permission or confirmation request.",
].join("\n");

export function withBotReplies(instructions: string): string {
  return [instructions.trim(), BOT_REPLIES].filter(Boolean).join("\n\n");
}

/** A bot's own words again, for the local model: it is too small for the forms and would put every answer in one. */
export function withoutBotReplies(instructions: string): string {
  return instructions.endsWith(BOT_REPLIES) ? instructions.slice(0, -BOT_REPLIES.length).trimEnd() : instructions;
}
