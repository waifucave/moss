# A plugin's own servers

A plugin whose host half runs in a process of its own (`host.process: "own"`) may start long-running programs on this
computer and show the pages they serve in its own panel. This is how a plugin brings an editor server, a notebook
server or any tool with a web front end.

## Declare it

```jsonc
{
  "downloads": {
    "server": { "url": "https://example.com/editor-server-darwin-arm64.tar.gz", "sha256": "…", "size": 123456, "unpack": "tar.gz" }
  },
  "host": {
    "entry": "host/index.ts",
    "process": "own",
    "outside": {
      "servers": [{ "name": "editor", "program": "download:server/node" }]
    }
  }
}
```

`program` is named as in `host.outside.programs`: a name found on the person's PATH, an absolute path, or
`download:<name>/<path>`, a file of one of the plugin's own downloads. A download's program runs only while the
download's SHA-256 matched and the file is still the one the engine checked (its size and modification time); the path
is a plain relative path inside the download, reached through no link. A server the manifest doesn't list doesn't start.

A plugin that MOSS ships may also name `staged:<path>`, a file the release put inside its own folder (a plain path from
the plugin's top folder, in a folder of its own). The engine checks every file of that folder against the digests the
release measured, once per engine run for each file (kept in memory, keyed by size and modification time), and starts the
program with that folder as its working directory, so its args can name the files beside it with relative paths. The
folder is the signed app's own: the program is given nothing to write there, and keeps its data, logs and caches in the
plugin's own data folder. `servers` and `spawns` take the same form `programs` does.
A plugin that isn't one of MOSS's own and names `staged:` in `servers` or `spawns` is refused as it is in `programs`:
"names a file MOSS's build stages, which only the plugins MOSS ships have".

The OK card says that the plugin runs a program as the person, outside MOSS's sandbox, kept running as a server on this
computer, and that its panel shows pages its own servers serve on this computer. A server run from a download meant for
another platform (the download's `platform`) is not named on a computer it isn't for, as that download's own line isn't. A
change to a declared server or its program asks again.

## Start it

```ts
const { url, token } = await api.outside.serve("download:server/node", [
  "${downloadDir}/out/server-main.js",
  "--host", "${host}",
  "--port", "${port}",
  "--connection-token-file", "${tokenFile}",
], { readyLine: "Extension host agent listening", name: "editor" });
```

The engine fills in:

| Placeholder | Value |
|---|---|
| `${port}` | a loopback port it picked: the server's last one when it is free (its page's origin, and what the page keeps in it, stays the same), else a new one |
| `${host}` | `127.0.0.1` |
| `${tokenFile}` | a file in the plugin's own data folder holding a fresh random token (mode 0600) |
| `${downloadDir}` | for a program in a download, that download's folder |

The args or env must name `${tokenFile}`. **Requiring the token on every request is the program's own business**, and so
is listening on `${host}` only: pass them through its arguments. The engine checks that the declared args name the
token file, and after the start that the port answers on 127.0.0.1 and on none of the computer's other addresses; a
server that answers elsewhere is stopped and the call is refused.

`serve` resolves once `readyLine` (plain text) shows on the program's stdout or stderr, or, without one, once its port
takes a connection, within 60 s. It answers `{ url: "http://127.0.0.1:<port>/", token }`. Keep the token in the host
half: a component asks its host half for it (`host.call`).

A second `serve` of a running name answers the running one. `api.outside.stop(name)` stops it. It also stops when the
plugin stops, is turned off or removed, and when MOSS stops.

## Show it

The layer of a plugin that declares a server may frame `http://127.0.0.1:*` and `http://localhost:*`; no other plugin's
layer may. A component frames the `url` it got from its host half.

Its page's own requests (scripts, `ws:` connections) and the frames it holds itself load too; nothing on another host
does.

The app's documents are cross-origin isolatable (`Cross-Origin-Embedder-Policy: credentialless`), and a page framed in one
must opt in to it. The app does that for the server's pages: on every response from a server page's own address (any path
and query on that loopback host and port, so the page, the frames it nests from its own origin and its workers) it adds
`Cross-Origin-Resource-Policy: cross-origin` and `Cross-Origin-Embedder-Policy: credentialless`, each only when the server did
not send that header. A header the server sent is kept as it is, so a server need not send either.

## Restarts

An exit nobody asked for starts the server again on the same port with the same token, after a delay that grows; after
too many inside a minute the engine gives up until the next `serve`. Each restart reaches the plugin's components as
the event `moss.outside.server-restarted` (`OUTSIDE_SERVER_RESTARTED_EVENT`) on `host.on`, with `{ name, url }`, so the
panel can say "restarted".

## On each system

It runs the same on macOS, Linux and Windows: no fence is involved, the program runs as the person. The plugin fence,
and with it the network proxy's floor (`network:public`), exists only on macOS; on Linux and Windows a plugin's own
processes already run unfenced, as the person.

## Programs you talk to

A plugin that needs a program's standard input and output rather than a page (a helper that streams frames, a command
line tool in a long conversation) declares it in `host.outside.spawns` and starts it with `api.outside.spawn`. No port, no
token and no network grant are involved: the engine carries the bytes.

```jsonc
"outside": { "spawns": [{ "name": "frames", "program": "download:tools/bin/framer" }] }
```

`name` is named as a server's and is unique across `servers` and `spawns` (one `outside.stop(name)` covers both); `program`
is named exactly as a server's is. At most four spawns. The OK card says the plugin runs a program as you, outside MOSS's
sandbox, keeps it running and talks to it through its input and output; a change to the list asks again. When the same program is also listed in `host.outside.programs` and is a file of one of the plugin's downloads, the card names it once, in one line that carries the download (what, how big, from which host, checked against its hash), the program running outside the sandbox with any arguments it chooses and your own access, and that it is kept running (and, for a spawn, talked to through its input and output); the spawn's, server's and download's own lines are then not repeated.

```ts
const p = await api.outside.spawn("download:tools/bin/framer", ["--fps", "18", "--out", "${downloadDir}/x"], { name: "frames" });
const out = p.stdout.getReader();          // the program's output, in order, in pieces of at most 32 KiB
const input = p.stdin.getWriter();         // each write goes to its input, in order
await input.write(new TextEncoder().encode("start\n"));
const { done, value } = await out.read();  // `done` after the last byte it wrote
const { code, signal, why } = await p.exited; // how it ended; null and null, with `why`, when the attachment was aborted
```

- It resolves once the process exists: there is no ready wait. A program that cannot be started (not found, not executable) is
  refused with why. `args` go to it as given (no shell); `env` goes on top of the person's own; `${downloadDir}` is filled for
  a program in a download, and there is no `${port}`, `${host}` or `${tokenFile}`. It runs in the person's home.
- **Output** is read only while it is attached and only as fast as the stream is read: a slow reader pauses the program's own
  writes once the operating system's pipe fills, and nothing is dropped inside a run. When the run ends, `stdout` ends after
  its last byte and `exited` resolves with the exit code (null when a signal ended it) and the signal's name.
- **Input**: a program that does not read slows the writer. `close()` ends its input; an exit after that counts as asked: no
  restart, and the next `spawn` starts it again.
- **Standard error** is never handed out. The engine keeps its last 40 lines for the log, and writes them only when the
  program ends without being asked.
- **One attachment** per running program. `spawn` of a running name attaches anew and aborts the earlier attachment's streams
  with why (bytes it had not read are lost); `restart: true` stops the program first and starts it afresh, for a program whose
  framing needs a clean start. `spawn` of a name that is restarting waits for that start.
- **Lifetime** is a server's: an exit nobody asked for ends `stdout`, makes `stdin` refuse with why, and starts the program again
  after a delay that grows (the engine gives up after too many in a minute; the next `spawn` starts it again); the host half
  attaches again by calling `spawn(name)`. A host half that reloads or restarts leaves the program running and its streams
  end; the new host half's `spawn(name)` attaches to it. `outside.stop(name)`, the plugin stopping, being turned off or
  removed, its folder changing and MOSS stopping stop it, with its streams aborted.
- The streams are the engine's own (`streams.fromEngine` and `streams.intoEngine` on an offer only the host half that made the
  spawn may open), with the hub's limits: pieces of 32 KiB, 256 KiB buffered, a 192 KiB window, and two of the plugin's 24 open
  streams for each running attachment.

