# Computer use

*Read this before you touch OpenSky, which apps a bot may use, the built-in browser, or the older computer-use code.*

There are two systems in this repository. **OpenSky** is the one MOSS ships. The other came with the code from the Mac app before MOSS; it is still here and tested, but nothing turns it on in MOSS.

## OpenSky

OpenSky is its own project (`waifucave/opensky`). It comes as a bundled plugin that offers one MCP server: a model writes a script that reads an app's window and clicks, types and scrolls in it. Browsers are apps like any other, and there is no separate browser tool.

| Part | Where |
|---|---|
| The plugin on macOS | `plugins/moss/plugins/opensky` |
| The plugin on Windows and Linux | `plugins/moss/plugins/opensky-browser` |
| Which OpenSky is taken, and its checksum | `moss.build.json` and `scripts/fetch-runtime.ts` in each |
| The question for each app, and the answers | `packages/core/src/approvals/app-access.ts` |
| MOSS's built-in browser, offered to OpenSky as one more | `packages/core/src/browser/attach.ts` |
| The person's own browser, through its extension | `packages/core/src/browser/own-browser.ts`, `approvals/browser-choice.ts` |
| The extension | `extensions/winter-for-chrome` (OpenSky for Chrome) |
| The program that sees and controls the screen | `native/screen` (`moss-screen`; on macOS inside "MOSS Screen", which holds the system's permissions) |

How it fits together:

- **Who uses a computer now** (the card in the chat): `packages/core/src/screen/bot-screen.ts` keeps one row for each bot and coding session at work on this environment, with the newest picture it took itself, in memory alone; `screen/works.ts` tells the person's other environments (`screen.work.told`, link feature `screen-work-1`) and hears of theirs. The devices read `screen.works`, `screen.work` and `screen_work_changed`. A screen is taken over with `screen.take`, a page of the built-in browser with `browser.take`. What the person holds stays the one shown until it is given back, whatever the bot goes on with. A private chat's use is told only to MOSS Code's windows on the environment that has the chat, and to the phone that started it; one it makes of another environment is shown to nobody.
- **A card for each app**, once. "Always allow" and "refuse" hold for every bot and agent on that environment until the person changes them in Settings. It shows at every level ([permission-cards.md](permission-cards.md)).
- OpenSky asks through MCP, before each act that reaches an app. The engine keeps the only list of answers; OpenSky keeps none.
- On macOS one program, MOSS Screen, holds Accessibility and Screen Recording for all of MOSS.
- On Linux under Wayland there is no mouse and keyboard; an app's own buttons and text fields still work.

- What a model reads about the tool, and why an act was refused, are OpenSky's own words (its `src/repl/text.mjs` and its errors): a number that no longer means its element, a covered element, a text that broke off, a paste nobody saw arrive. The engine hands them on as they are; it only looks for two of them (`withRefusals` and `withOwnWindow` in `runtime-sdk/turn-loop/plugin-mcp.ts`), so a change of those two there needs one here.

To change what OpenSky itself does, change it there and move the pin here. Don't patch the fetched copy.

## The built-in browser

Its pages live in MOSS Code's program (`apps/desktop/src/main/browser`), or in a headless one the engine starts (`packages/core/src/browser/headless`). The engine's `browser/service.ts` owns the tabs, whoever looks at them: the panel, a phone, a bot. A person can take a tab over from any of their devices; the bot waits until they give it back (`browser/handback.ts`, `browser/remote-take.ts`). A bot uses a browser profile of its own unless the person lets it use theirs.

What its pages may reach is decided at each connection (`browser/network.ts`, the same file in both programs): the proxy the person set (`browser.proxy`), and the bots they let on the local network (the bot's own `lan`). `daemon-parts.ts` follows both and tells the program that runs the pages when it comes, at each change, and again when a telling failed (`app.browser.configure`). An open page takes a new proxy without loading again: its old connections end at once, except those to a place where a request that changes something (a form, an order) is on its way, since Chromium would send it a second time: these end when it is answered, and after 30 s it is given up (`browser/writes.ts`, the same file in both programs). A bot switched on or off the local network keeps its pages in the app, and loses at once what they hold open there when it is switched off: such a bot has listeners of its own (`NetworkFilter.endLan`). The engine's own headless browser starts that bot's browser again instead, and opens its pages at their addresses. An agent switches one on, or changes the proxy, only with the person's yes on a card, whichever tool it uses (`needsTheirYes` in `settings-list/change-policy.ts`), and the environment refuses one that comes without it. A proxy address never holds a name or a password. A tab on a phone uses the phone's own network and takes neither.

## The older system

The `computer_v2` tool (`packages/core/src/computer-use`, `capabilities/computer-v2.ts`) needs a signed Mac helper, "Winter Computer Use" (`apple/ComputerUse`), which MOSS doesn't ship. Without it the tool isn't offered.

- Its tests run, and CI builds its worker (`verify:automation-worker`). Keep them green or remove the whole.
- The wire contracts are [the helper's](../../apple/ComputerUse/PROTOCOL.md) and [the browser host's](../../apple/ComputerUse/WinterBrowserHost/PROTOCOL.md). A test holds the second to the code (`packages/core/test/computer-use/extension/parity.test.ts`).
- `dev:helper` and `dev:headless` refuse to run: they would take over the older app's helper and its permissions on that Mac.
- **Never run its live suite** (`e2e:cu-live`) from an agent. It takes over the screen.
- How it was built, in detail: [computer use](../archive/old-app/computer-use.md), [browsers](../archive/old-app/computer-use-browsers.md), [the windowless browser](../archive/old-app/headless.md).
