# Who called a tool

In a host MCP server, call `api.tools.currentCaller()` while serving a tool call.
It needs no extra capability. A component or a handler outside a tool call cannot use it.

The result gives the session id (`sessionId`) and kind (`sessionKind`). A session with a bot also
has its stable id (`bot`) and, when available, its current display name (`botName`).
Older cores omit `botName`. A coding session usually has neither bot field.

Use `sessionId` for the session's working files and `bot` for anything keyed by bot.
For a signature, read the name on each call and save the text with the new entry.
A rename then affects only later entries.

```ts
if (!("tools" in api) || !api.tools) throw new Error("This host has no tool caller information");
const caller = await api.tools.currentCaller();
const signature = caller.botName ?? caller.bot ?? (caller.sessionKind === "coding" ? "MOSS Code" : "Agent");
```
