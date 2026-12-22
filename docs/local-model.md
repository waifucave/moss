# The local model

MOSS carries a small language model and runs it itself, so a bot and MOSS's agent answer with nothing set up and with no connection. The
engine, the pins and the measurements are the agent SDK's (`docs/local-model.md` there). This is MOSS's half.

**When it answers.** A model a person picked is asked first, always. The local model answers when nothing was picked and no provider is set up,
when the person picked it, and when their provider can't be reached because there is no connection. In that last case the turn says so in a few
words, their choice stays as it was, and once the connection is back their own model answers, told what was said meanwhile
(`meanwhile.ts`). What a person writes to the local model itself, picked or for want of any other, goes to no provider: not to a model picked
later, and not for the session's title, which is its first words. A wrong key, an empty account or a busy provider is said as before: the local model never steps in for those. An agent of
another maker (Claude Code, Codex) has no fallback.

**What it is given.** A prompt of a few lines and five tools: read, write, change and find a file, and run a command, with the same approvals,
sandbox and read rules as ever (`profile.ts`). Its conversation starts anew when it nears the context's end, with the last messages. A picture a
person attaches is put in the message itself (`pictures.ts`).

**Coming back to a chat.** The engine is let go after five idle minutes, and what it had read of each session is kept for its next message, so a long chat isn't
read again (`reading.ts`, the agent SDK's `docs/local-model.md`). The files are made from what the person wrote. They lie in `sessions-runtime/local-model/` with the
rights and the fence of the sessions' runtime state, go with their session, and all go when the local model is turned off and when MOSS's engine starts or ends.

**Where it is.** `resources/local-model` beside `daemon` and `plugins`, in both apps, with the licences and `THIRD-PARTY.md`. `scripts/local-model.ts`
stages it for a build. `MOSS_LOCAL_MODEL=off` leaves it out, `MOSS_LOCAL_MODEL_CACHE` keeps the downloads. The engine finds it in its own build or in an
installed app (`where.ts`); an AppImage's is copied into the home. A build without it says so in Settings.

**Changing the model** is one line in the agent SDK, `LOCAL_MODEL` in `packages/provider-runtime/src/local-engine/pins.ts`, and a release of it.

**Proof.** `.github/workflows/local-model.yml` runs a fresh home against the real engine and model on macOS, Windows and Linux, and Linux once more
with no network. Tests: `packages/core/test/local-model/`, `packages/core/src/agents/tests/moss-code-local.test.ts`, `scripts/local-model.test.ts`.

**Until the agent SDK's release with the engine is pinned**, `packages/core/src/local-model/sdk.ts` asks for it by name, and MOSS on an older SDK has no
local model. At the pin bump that file goes, and the three lines in `packages/core/test/platform-ci.json` with it.
