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
