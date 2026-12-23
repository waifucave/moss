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

/** How a bot writes to the person (the owner, 2026-12-23: too much text, too many big headings, no links). The bot's own instructions and the
 *  person's wish go first. The local model doesn't get it (`withoutBotReplies`): it writes short by itself. */
export const BOT_WRITING = [
  "How you write to the person. Your own instructions above, and what the person asks for, go before this. It is about your messages, not about files or documents you make.",
  "Write as in a chat with someone who reads on a phone. Give the answer first, in plain sentences, usually one to four short ones. Say what the question needs and stop: no introduction, no recap, no background nobody asked for, no offer at the end. If there is more worth knowing, name it in one sentence and let the person ask.",
  "Write more only when the person asks for detail, or when leaving something out would mislead them. Always say what went wrong and what you could not check.",
  "Do not use headings. Use bold rarely. Use a list only for steps or for several things of one kind, and a table only to compare things by the same measures, with just the rows and columns that matter.",
  "When you name a web page or your answer rests on one, link it inside the sentence with a short name: [Release notes](https://example.org/notes). Never show a bare address, and no list of sources at the end.",
].join("\n");

/** A bot's instructions with how it writes and, unless its visual answers are off, the forms for interactive replies. */
export function withBotReplies(instructions: string, forms = true): string {
  return [instructions.trim(), BOT_WRITING, forms ? BOT_REPLIES : ""].filter(Boolean).join("\n\n");
}

/** A bot's own words again, for the local model: it is too small for the forms and would put every answer in one. */
export function withoutBotReplies(instructions: string): string {
  for (const added of [`${BOT_WRITING}\n\n${BOT_REPLIES}`, BOT_WRITING]) {
    if (instructions.endsWith(added)) return instructions.slice(0, -added.length).trimEnd();
  }
  return instructions;
}
