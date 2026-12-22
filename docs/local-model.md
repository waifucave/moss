# The local model

MOSS carries a small language model and runs it itself, so a bot and MOSS's agent answer with nothing set up and with no connection. The
engine is llama.cpp, run by the agent SDK (`docs/local-model.md` there, with why it is that one on a Mac too). The model and everything around it are MOSS's.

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
facts. Changing the model is changing that one constant.

**Coming back to a chat.** The engine is let go after five idle minutes, and what it had read of each session is kept for its next message, so a long chat isn't
read again (`reading.ts`, the agent SDK's `docs/local-model.md`). The files are made from what the person wrote. They lie in `sessions-runtime/local-model/` with the
rights and the fence of the sessions' runtime state, go with their session, and all go when the local model is turned off and when MOSS's engine starts or ends.

**Where it is.** `resources/local-model` beside `daemon` and `plugins`, in both apps, with the licences and `THIRD-PARTY.md`. `scripts/local-model.ts`
stages it for a build. `MOSS_LOCAL_MODEL=off` leaves it out, `MOSS_LOCAL_MODEL_CACHE` keeps the downloads. The engine finds it in its own build or in an
installed app (`where.ts`); an AppImage's is copied into the home. A build without it says so in Settings.

**Proof.** `.github/workflows/local-model.yml` runs a fresh home against the real engine and model on macOS, Windows and Linux, and Linux once more
on a network that goes away and comes back (`scripts/ci/no-internet-e2e.ts`). Tests: `packages/core/test/local-model/`, `packages/core/src/agents/tests/moss-code-local.test.ts`, `scripts/local-model.test.ts`.

**Until the agent SDK's release with the engine is pinned**, `packages/core/src/local-model/sdk.ts` asks for it by name, and MOSS on an older SDK has no
local model. At the pin bump that file goes, and the three lines in `packages/core/test/platform-ci.json` with it.
