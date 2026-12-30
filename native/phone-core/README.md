# phone-core

> **Testing locally:** only `cargo test --lib --test typed --test vectors`, on AC power: they open no listener. `tests/hostile.rs` and `tests/engine.rs` start iroh endpoints, and on a Mac any test binary that does makes the firewall ask the person at the screen whether it may accept incoming connections (a new dialog for every rebuilt binary), even though every listener the tests create binds loopback (iroh opens a socket of its own on all interfaces). Those two run ONLY on GitHub (they return at once unless `GITHUB_ACTIONS=true`), through the phone-core workflow.

The phone apps' shared core (spec §8, §5.5, §10; lane PC): one Rust library that MOSS and MOSS Code on the iPhone (Swift) and on Android (Kotlin) use to pair with a person's computer, hold the link, call the engine and sign card answers. Each app has native screens over it; each pairs on its own (`PhoneApp`).

## What it does

- **Keys.** It creates the device's link key and its answer key, and keeps them only through `SecretStorage`, which the host app implements over the iOS Keychain or the Android Keystore. The core writes no file of its own but in the MOSS folder it is given (below), and no key or secret ever appears in `Debug` output or an error. The answer key is an Ed25519 seed held in memory, so `held` is `keychain` or `keystore` and never `secure-enclave`.
- **Pairing, as the joiner** (`links/pairing.ts`):
  - QR → `begin_pairing` → `words()`.
  - Then either `confirm()`, which returns the `PairedComputer`, or `reject()`.
  - The pair credential (its signing key and pair secret) and the group key go to the host's storage.
- **The link** (`links/transport.ts`): one connection on `clover/link/1`.
  - It carries the peer hello, lanes, pings and the idle limit.
  - The client protocol runs on its own stream, `clover/rpc/1` (`links/remote-clients.ts`), as role `remote`.
  - The phone re-dials with the engine's backoff, at once on `network_changed`, and never more than 5 s apart while the app is in front (`in_front`). It stops only when the computer revokes it.
  - **Where it dials** (`src/net.rs`): the relay and addresses the computer was last reached at, then after 1.5 s every relay it may be on (at once when no relay is known, or after a failed try). A computer changes its addresses and its relay as it restarts and moves, so each connection's own are kept in the computer's record (`computers::keep_routes`) for the next dial and the next start. A place is only somewhere to knock: a connection counts when the far side proves the computer's key, and nothing else of the record changes.
  - **A dead endpoint** (`src/endpoint.rs`): iOS takes the sockets of an app it put away. After dials nothing answered (one after a return, two otherwise, then more and more) the next goes out on a fresh endpoint with the same device key. `try_again` asks for that at once.
  - **What a screen may say** (`reach`): `Trying`, `CantReach` (at least two tries over every way failed, and 8 s went by; it goes on trying), `NotPaired` (the computer answers, and says so), `Removed`, `Up`.
  - **Its log** (`take_log`): plain lines on each try, for the app to write into the phone's own log. No address, key or code is in them.
  - `paired_by_code(qr)`: a code of a computer this core is paired with says only where it is now; nothing is paired twice.
  - On each connect it runs `protocol.hello`, then `events.subscribe`, then `card.list`.
- **The MOSS folder** (`src/folder.rs`, `src/link/files_phone.rs`; `packages/protocol/src/phone-files.ts`): `serve_folder(PhoneFolder)` before `connect`, by the MOSS app only. The agents of the person's paired computers list, read, write, move and delete there over the stream `files.phone`, eight calls and no other; a path that leaves the folder or goes through a link is refused here. A file that is arriving waits outside the folder until it is whole, and goes on after a break.
- **The engine's calls, typed** (`src/engine.rs`), the one place that reads the engine's JSON for both apps. On `Connection`:
  - bots: `bots` (with each face from `bot.records`), `bot_summaries`, `conversation(bot, before, limit)`, `mark_read(bot, at)`, `create_bot(name, model, instructions)`;
  - sessions: `sessions`, `history(session, before, limit)`, `stop`, `set_model(session, model, effort)`, `composer_offers`, `open_questions`, `pending_question`, `answer_question(session, call_id, answers)`;
  - starting a coding session: `backends`, `start_options(backend, computer)`, `recent_start`, `start_session(StartRequest)`;
  - `models(session)`, `commands`, `run_command(name)`.
  - Events: on every `Up` the app re-lists (bots, summaries, sessions, the open conversation) rather than apply events across a reconnect, which may have missed some. `BotChanged`, `BotSummaryChanged`, `BotOrderChanged`, `BotRemoved`, `SessionChanged` and `SessionEvent` (a session's log as a conversation shows it, `SessionItem`) come typed; anything else stays a `Notification`. `call(method, params_json)` stays for what isn't typed.
  - Decoding never panics: unknown fields are ignored, unknown kinds and states are `Other { value }`, an item whose id isn't one is dropped, a malformed answer is `Protocol`. Text a person reads goes through the visible-text rule; a value handed back to the engine (ids, models, efforts, folders, a question's text) is kept exactly or dropped, never rewritten.
  - `open_questions(session)` reads `session.openQuestions` (the open questions in the order asked, at most 4); `pending_question` is the newest of them. On an engine without that door both read the newest 200 events of the log, which misses a question asked before them. Each answer is keyed by its question's text as given; a question the engine cut to 2000 units (ending in an ellipsis) is keyed by the cut text.
  - Checked against the protocol's own fixtures (`tests/typed.rs`), against samples each method's own result schema accepts (`typed` in the vectors), and against the real engine (`tests/engine.rs`).
- **Messages:** `send_message(session, text, client_message_id, images, files)` (and `send_waiting_message`, the same with `wait`: it waits for the running turn's end) (and, to a bot, `send_reply`, the same with the message it answers) signs the person's message with the answer key over `userMessageSigningInput`, as the desktop app does. The hash covers the attachments.
  - `stage_image(session, media_type, data)` (`session.stagePicture`) and `stage_file(session, name, data)` (`session.stageFile`) send in the chunks the conversation's composer offers (`session.composerOffers`; 512 KiB from an engine without it; a size outside 4 KiB to one link frame is refused), each request well under the link's 1 MiB frame, and give the paths to name in `images` and `files`. Each answer must hold strictly more bytes than the last and no more than were sent, in no more rounds than there are chunks. An upload that fails, or whose caller stops waiting, is dropped at the computer. A path is passed on exactly as the computer gave it (it is signed in the message's hash), or refused when it holds a hidden character; it is never rewritten.
- **Cards** (`protocol/src/approvals.ts`): every card reaches the app as a `CardView` object, from `CardRequested`, `PendingCards` or `fetch_card(id)`. Only the core makes one (no constructor crosses the FFI): it has checked the card and rebuilt its hash from its content (SHA-256 over canonical JSON, keys in UTF-16 order, numbers and escapes as JS writes them). A card is refused (`TamperedCard`) when the hash differs, or when `fetch_card` gets back another card than the one asked for.
  - `answer_card(card, option, children)` takes that same object back and signs only it: issued by this connection, still pending, its hash recomputed from its own content. Nothing is fetched between the tap and the signature, and the option and checkboxes must match the card and the protocol's patterns.
  - `card.pending()` and `card.outcome()` follow `card_resolved` (also the `CardResolved` event) and the phone's own accepted answer; an answer to a card no longer pending is refused by the core. A connection tracks at most 512 waiting cards and 512 recent resolutions, oldest dropped first.
- **What a computer sends is bounded**:
  - a lane frame is at most 1 MiB, and its CBOR at most 4096 items and 32 levels deep, with repeated keys found in linear time;
  - a client message is at most 4 MiB. One over that, up to the link's 16 MiB, is read to its end and dropped: an answer fails only its own call (`Refused`), anything else is reported as `MessageDropped`, and the link stays. Past 16 MiB the link closes;
  - queued events are capped in count and in bytes.

  Anything malformed closes that one link, with a reason in the core's own words, never the computer's text, and the core re-dials. Every call under way then ends at once.
- **What shows** follows ONE rule, the protocol's `visible-text.ts`, ported in `src/visible.rs` and held to the protocol's own function (`tests/visible_vectors.json`, and live in `tests/vectors.rs` once the engine's tree has it): a hidden character is drawn as its escape (`U+202E`), never deleted; tab, line feed and carriage return stay; a joiner stays in a name only between two visible non-ASCII characters. The name rule uses it, so "Stu" + ZWNJ + "dio" is refused as the engine refuses it.
  - The computer's own words reach the app only through it, capped, in fields named for them: `CoreError::Rpc.computers_words`, `AnswerOutcome.computers_reason`, `TamperedCard.computers_id`, `StagedFile.computers_name`.
  - `visible_text(text, name)` is the same rule for the apps: each app applies it to every string of a card's `card_json` it draws (field texts, code, list items, row labels and values, option labels), with `name` for a value that is a human name. A lone surrogate in the engine's JSON reads as U+FFFD, as JS's `toWellFormed` makes it.
- **The computer's record** is checked as the engine checks a peer's:
  - its name by the engine's name rule (`src/names.rs`, a port of `devices/names.ts`);
  - its kind must be a computer (`desktop`, `server` or `cloud`), its os from `DeviceOs`, and it may carry no phone app.

  Refusals use the engine's closed codes, in the core's words. The phone's own name is made safe as the engine makes its own.
- **Storage:** `load` answers `None` only for "no such item". A store that can't be read now answers `NotAvailable`. The core never makes keys over keys it couldn't read, nor while computers are paired. Group-key item names are a hash of the computer's group id. `forget_computer` deletes every item of that computer. A re-pairing saves the new items and record first and only then deletes the old pairing's items; a save that fails leaves the old pairing whole and removes what it saved. Seeds the core holds are zeroized when dropped, and handed to the store by move.
- **An open pairing:** forgetting the last computer is refused while a pairing shows its words or confirms, and a confirm refuses to complete if the phone's keys changed since it began.
- **A cancelled confirm:** once called, `Pairing.confirm` runs to its end even when the app stops awaiting it, so the phone ends as the computer does: both confirms crossed, both keep the pairing; the computer cancelled, closed or timed out, neither does. To stop it, call `reject`, also while it waits: the computer is told, its card is withdrawn, and `confirm` ends with `Closed`. The computer decides which came first: when its person's yes did, `confirm` still ends with the computer, paired on both.
- **Sending:** one writer per connection writes the frames in order. A frame whose write has begun finishes whole; one whose caller stopped waiting before its turn is dropped unsent (an abandoned answer is never sent later). A call's timeout covers its wait in the queue, its write and the answer. A `Timeout` after a frame began writing doesn't mean the computer didn't get it: a call that changes something may have happened, so the app re-reads before it retries. The queue holds at most 4 MiB; a call that would overfill it, or a message over the link's 1 MiB, fails at once in plain words.
- **Watching a tab:** `watchable()` (`browser.watchable`) lists the tabs on the computer the person may watch; `watch_tab(tab, max_kbps)` (`browser.stream`, H.264 or JPEG, never VP8) waits for the computer's stream and returns a `TabWatch`: `next_frame()` brings `Config`, then `Frame`s, then `Ended`; `stream()` names the watch in a call about it (`browser.device`); `ack(timestamp_us)` after each is decoded or dropped (written in the order the frames were handed out); `stop()`. Video never goes through `next_event` (its queue drops its oldest). The phone serves no streams except this one: the computer's `browser.stream` stream is taken only when its id is the one `browser.stream` answered (the computer opens it before the answer, so one that arrives while a `watch_tab` call is in flight waits for it), and every other stream is reset. A frame is checked against the format (`packages/core/src/browser/stream.ts`): its own length, at most 16 MiB, a config and an end at most 64 KiB; what is read and not yet taken is at most 8 frames and 24 MiB. A frame that isn't one ends that watch (`Broken`) and resets its stream; the link stays. Code: `src/link/tab_watch.rs`; rows: `tests/watch.rs` (GitHub only) and the unit tests in that file.
- **Taking over a watched tab:** `TabWatch.take()` (`browser.take {id, stream}`; the bot pauses) opens a link stream the phone opens itself, label `browser.input`, priority `control`, meta `{stream}`; `send_input(TabInput)` writes one JSON line per link frame (`TabInputEvent`, at most 4 KiB with its newline, coordinates in the stream config's width and height). A backed-up queue (128 events) drops moves, enters, leaves and wheel steps (the newest replaces the one behind it) and never clicks or keys, which are refused only at 1024 queued. `give_back()` writes what was queued, then `browser.giveBack {id}`; the computer also gives the tab back when the watch ends. Code: `src/link/tab_input.rs`; rows there and in `tests/watch.rs`.
- **The phone's own browser (Path A):** the computer opens a link stream labelled `browser.phone` (control priority) to the phone and drives the phone's tabs with JSON requests `{id, method, params}`. The core serves only that label besides the watch's own stream, bounds each request (1 MiB, one JSON object a frame; anything else ends that stream, not the link), and passes the objects through: `Connection.next_phone_item()` brings the next (`Request { json }`, or `StreamEnded` when the stream ends or a newer one replaces it, so the app closes the bot's tabs), `send_phone_message(json)` sends an answer `{id, ok, value | error}` or a tab event (refused while the computer has no such stream open). What the messages mean is the app's, on lane B3e's wire. Code: `src/link/tab_phone.rs`.
- **Cancellation:** a call the app abandons aborts its work at the next await, and its pending entry goes with it. `next_event` takes an event off the queue only when it returns it.
- **Bindings:** UniFFI 0.32. Swift and Kotlin come from one definition, the `#[uniffi::export]` items. Every async call runs on the core's own tokio runtime, so it completes whatever executor awaits it.

## Byte for byte

The engine's TypeScript is the reference. `tests/vectors.rs` runs `tests/harness/vectors.ts`, which calls the engine's own functions on fixed inputs, and requires the same bytes from the core for each of:

- the CBOR encoding;
- the device id, a deterministic signature and the strict-point verdicts;
- the nonce commitment, the three transcripts, both proofs, the four words, the pair secret and the pair id;
- the pair, admit and answer-key statements;
- canonical records;
- canonical JSON, the card hash and the answer's signing input.

## Build and test

```sh
cargo test --manifest-path native/phone-core/Cargo.toml          # unit tests
# against a real engine (temp home, the real sidecar on loopback, no relay) and the vectors:
cargo build --release --locked --manifest-path native/link/Cargo.toml
MOSS_PC_ENGINE_TESTS=1 cargo test --manifest-path native/phone-core/Cargo.toml -- --test-threads 1
# bindings
cargo run --features bindgen --bin uniffi-bindgen -- generate --library target/release/libmoss_phone_core.<so|dylib> --language <kotlin|swift> --out-dir <dir>
```

CI: `.github/workflows/phone-core.yml`. It is not part of the gate and runs only when these paths change.

- `rust`: the tests above.
- `android`: builds the core for x86_64 with cargo-ndk, generates the Kotlin bindings, starts an engine on the runner, and runs `android/`'s instrumented test in an emulator. The test checks that async calls complete, then pairs, calls, hears a card and answers it. The emulator reaches the runner at `10.0.2.2`.
- `ios`: builds the XCFramework and the Swift package, and runs a Swift test that pairs with a local engine.

## What it may touch

- UDP sockets for iroh.
- HTTPS to the relays, when a relay is chosen.
- The host's `SecretStorage`.

It reads and writes no files.
