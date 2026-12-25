# The local model

MOSS runs a small language model itself, so a bot and MOSS's agent answer with nothing set up and with no connection. The apps carry its engine; the model
is downloaded once, after the first start. The engine is llama.cpp, run by the agent SDK (`docs/local-model.md` there, with why it is that one on a Mac too). The model and everything around it are MOSS's.

**When it answers.** A model a person picked is asked first, always. The local model answers when nothing was picked and no provider is set up,
when the person picked it, and when there is no internet and they allow it (below). In that last case the turn says so in a few
words, their choice stays as it was, and once the connection is back their own model answers, told what was said meanwhile
(`meanwhile.ts`). What a person writes to the local model itself, picked or for want of any other, goes to no provider: not to a model picked
later, and not for the session's title, which is its first words. A wrong key, an empty account or a busy provider is said as before: the local model never steps in for those. An agent of
another maker (Claude Code, Codex) has no fallback.

**What it is given.** A prompt of a few lines and five tools: read, write, change and find a file, and run a command, with the same approvals,
sandbox and read rules as ever (`profile.ts`). Its conversation starts anew when it nears the context's end, with the last messages. A picture a
person attaches is put in the message itself (`pictures.ts`).

**No internet.** When a turn can't reach the person's model because this environment has no connection, one card asks: "No internet. Use the local model instead?",
Allow or Wait (`offline.ts`). One answer counts for every chat until the connection is back; the card follows the person to the chat they write in. Wait keeps the
messages in line, a restart included, and they are sent by themselves. The connection back closes the card. Settings, Models: ask, always use the local model, or never
(it waits, unasked). Routines ask nobody: they wait and run once, run on the local model, or skip the run, as the setting or the routine's own `offline:` says. With no provider
set up at all the local model answers unasked. A provider that is down or refuses a key is an error as ever: before a turn counts as "no internet" the provider's
host and MOSS's own handshake service both have to be out of reach.

**The model** is MOSS's own choice, not the agent SDK's: `packages/core/src/local-model/model.ts` names its files by address and SHA-256, its licence and its
facts. Changing the model is changing that one constant, and making its release (`local-model.yml`, its `release` input).

**Coming back to a chat.** The engine is let go after five idle minutes, and what it had read of each session is kept for its next message, so a long chat isn't
read again (`reading.ts`, the agent SDK's `docs/local-model.md`). The files are made from what the person wrote. They lie in `sessions-runtime/local-model/` with the
rights and the fence of the sessions' runtime state, go with their session, and all go when the local model is turned off and when MOSS's engine starts or ends.

**Its files** (`files.ts`). The model's 1.2 GB come some minutes after the engine's first start, from a release of our own on GitHub (`model.ts` names it: a
pre-release that is never the latest, made from the maker's own files by `local-model.yml`), into `<home>/run/local-model`: one copy for both apps, which the
bots' fence keeps closed and an update leaves alone. A break goes on where it ended, a restart included. A file is checked against its SHA-256 as a whole before
it has its name, and one that isn't right is thrown away and never run. It waits for 3 GB of free space, for a connection that isn't paid by the amount and a battery
that isn't low (`moment.ts`), and for a turn to end; what the person starts in Settings doesn't wait for the first two. A copy an older app still carries, or an older
AppImage left in the home, is taken over. A new model comes beside the old one, which answers until the new one is whole. One line in Settings, Models, says how far it
is, and pauses, removes or fetches it again (`localModel.files` in the settings: `paused`, `removed`, or nothing).

**Until it is there** nothing promises it: `setup.state` has no `localModel` and says in `localNotHere` where the files stand, no list shows its row, and a turn that would
fall to it is refused with that sentence and the other ways (a provider, a sign-in). With no internet a message waits, unasked.

**Where the engine is.** `resources/local-model` beside `daemon` and `plugins`, in both apps, with both licence texts and `THIRD-PARTY.md`. `scripts/local-model.ts`
stages it for a build. `MOSS_LOCAL_MODEL=off` leaves it out, `MOSS_LOCAL_MODEL_CACHE` keeps its download. MOSS's engine finds it in its own build or in an
installed app (`where.ts`); an AppImage's is copied into the home. A dev copy (`bun run dev:copy`) stages the same file with the same check into `dist/dev/local-model`,
and says in one line when it couldn't be downloaded. A build without the engine has no local model: Settings shows nothing of it, and nothing is asked or downloaded.

**Proof.** `.github/workflows/local-model.yml` runs a fresh home against the real engine and model on macOS, Windows and Linux, and Linux once more
on a network that goes away and comes back (`scripts/ci/no-internet-e2e.ts`): all day on the shared branch, and from a branch's own run when the branch
changed what it tests. Tests: `packages/core/test/local-model/`, `packages/core/src/agents/tests/moss-code-local.test.ts`, `scripts/local-model.test.ts`.
