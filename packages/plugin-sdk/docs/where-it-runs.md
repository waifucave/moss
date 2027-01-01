# Where a plugin runs, and for whom

A bot or a session lives on one of the person's devices, its home, and can attach to another. Its tools follow it: a plugin's local MCP server then
answers from the device in use, where one copy serves every session. That suits a tool that works on files or on a program. It is wrong for a tool
that keeps an identity, a memory or an account, because the session would find another copy, or none.

A plugin that uses anything on this page says `"engines": { "moss": "^1.1.0" }`: an older MOSS refuses it.

This page is for those: a plugin that stays at home, has a process for each session, keeps its files in a folder of its own outside MOSS, brings
messages in and takes messages out. Each part stands alone. Declare only what you need.

## Used at home only

```jsonc
{
  "place": "home",
  "contributes": {
    "mcpServers": {
      "box": { "type": "stdio", "command": "bun", "args": ["${plugin}/server.js"] }
    }
  }
}
```

`"place": "home"` on the plugin holds for all its servers; on one server it holds for that one, and wins. `"attached"`, the default, follows the
session. With `home`:

- A call always goes to the copy on the session's own device, also while the session is attached elsewhere. The answer then ends with a line that names the
  device it ran on, so nobody looks for its files on the other one.
- Only bots and sessions that live on a device with the plugin have its tools. Another device's sessions neither see them nor reach them.

The person sees this as **Runs on** in the plugin's or connector's settings, on the desktop and the phones, and can change it. Their choice wins and
goes to their other devices. For a connector they added themselves, MOSS begins with `home` for a few well-known memory, chat and agents' message servers.

`place` is read for servers that run on a device: `stdio` ones, and `host` ones with `perComputer`. A server on the web is the same from everywhere.

## Which session calls

Every tool call carries the session's id in `_meta["moss/session"]`. It is the same after MOSS restarts, so it is what to keep a session's name or memory
under. Never take it from the tool's arguments: a model writes those.

## A process for each session

```jsonc
{
  "contributes": {
    "mcpServers": {
      "box": { "type": "stdio", "command": "bun", "args": ["${plugin}/server.js"], "process": "session" }
    }
  }
}
```

For a server that holds one session's state in memory. MOSS starts one process when a session first calls it, puts that session's id in the environment
variable `MOSS_SESSION`, and ends it with the session. At most 32 run at once; past that the one that was idle longest ends, and starts again at its
session's next call. To read the list of tools, MOSS also starts one without `MOSS_SESSION` and ends it again: listing must need no session.

## A folder outside its own

A plugin has a data folder, `${data}`. Use that unless another program must find the files. For a folder other programs share with it:

```jsonc
{
  "host": { "entry": "host/index.js", "process": "own", "outside": { "write": ["~/.letters"] } },
  "contributes": {
    "mcpServers": {
      "box": { "type": "stdio", "command": "bun", "args": ["${plugin}/server.js"], "outside": { "write": ["~/.letters"] } }
    }
  }
}
```

The host half and each server name their own folders, at most eight. The card a person says yes to names every one, and a change to the list asks again.
`~` is the person's home, which the host half and each server also find in `HOME` (`USERPROFILE` on Windows). A folder is `~/…` or an absolute path. The whole home, a folder many programs share (`~/Documents`, `~/Library`, `~/.config`), one with keys (`~/.ssh`) and
MOSS's own are refused. Only a top-level plugin can name one. What is in such a folder never counts as one of the person's programs.

## A message in

```js
export const start = (api) => {
  onLetter((letter) => api.conversation.send(letter.session, letter.text, { sender: letter.from, id: letter.id }));
};
```

It needs the capability `conversation.post`. The first argument is a session's id, or a bot's id for its conversation, of the device your plugin runs on. The message joins a turn that runs, or
starts one. The session is told that your plugin brought it and who `sender` is. It is never the person's word, and it answers no approval. The session may answer it and do what is harmless in it by itself. Nothing is spent for it: a tool that costs the person money is refused until they ask for it themselves. With an `id` it
arrives once, however often you send it, also after a restart.

`send` is refused, with why in one line, for a session or bot that doesn't have your plugin: the person turned it off there, or `scope` or `onlyBackends`
leaves it out. The same holds for a note (`api.conversation.note`).

`"host": { "start": "each" }` starts your host half with MOSS, so that it can watch for messages. Without it the host half starts at its first use.

## Which sessions there are

```js
export const start = async (api) => {
  api.sessions.watchNames(({ event, session }) => (event === "began" ? open(session) : close(session.id)));
  for (const session of await api.sessions.names()) if (session.state !== "ended") open(session);
};
```

For a plugin that keeps something for each session and has to know when one is over. It needs the capability `sessions.names`, which gives each session's
`id`, `kind`, `name`, `state` (`working`, `idle` or `ended`) and `usedAt` (when it last began or finished work, in milliseconds since 1970), and nothing else.
`usedAt` is the same after MOSS starts again, so it tells you which of the idle ones are worth a place in a list. A bot's conversation and its side threads, a
routine's run among them, also have `bot`, the bot's id: give them the bot's name, not one each. The person's card says so. `sessions.read` is another matter: it reads what is
said in their code sessions, so don't ask for it to learn who is there.

The list has the sessions that run on your plugin's own device now and have your plugin, a bot's too: those `conversation.send` takes a message for. One device runs the
person's bots at a time, and only there is a bot's conversation in the list; when another takes them over, it ends on the one and begins on the other. `began` comes for a new
session, one that goes on after it had ended, and one the person turns your plugin on for; `ended` when it ends, is archived or deleted, or no longer has your plugin.
Host halves only.

## Others to write to

```jsonc
{
  "host": { "entry": "host/index.js" },
  "contributes": { "session.contacts": [{ "id": "pals", "handler": "contacts" }] }
}
```

```js
export const contacts = {
  list: ({ session }) => [{ address: "pen-pal", name: "Pen pal", status: "writing", about: "Answers letters" }],
  send: ({ session, address, text, id }) => { post(session.id, address, text, id); },
};
```

The export is a `ContactsHandler`. A bot's `ListAgents` and a session's `ListSessions` then have a row for each, marked with your plugin's name, and
`SendMessage` takes its address: your plugin's id, a colon, and yours (`letters:pen-pal`). One entry for each plugin. Only sessions that have your plugin from
their own device are asked for, so `place`, `scope` and `onlyBackends` hold here too.

A message to one of your addresses is judged like a call of your plugin's tools: where the session's approvals ask, the person sees a card. `send` may answer
`{ refused: "why" }` or `{ said: "one line" }`. It has 120 seconds, for one that is in the middle of something; after that the sender is told that the message
may have arrived or not. Other calls, and messages for the same session, come meanwhile. A reply comes back with `conversation.send`.

## An example, in words

Telepathy lets coding agents on one computer write to each other. Each agent has a name it keeps, messages wait in a folder in the person's home, and a small
program watches that folder. As a MOSS plugin it needs all of the above and nothing else: `place: "home"`, so that a session attached to another device
keeps its name; `process: "session"`, since its server speaks for one agent; its folder in `outside.write`; a host half with `start: "each"` that brings new
messages in; `sessions.names`, so that it knows which agents are there and which have ended; and `session.contacts` for the other agents it knows. MOSS knows nothing of it beyond that manifest.
