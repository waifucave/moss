// The marker the signed-out Account scene of the renders writes in the render folder while it is drawn (test-runs.ts); the fake engine's
// `account.status` reads it (scripts/render.ts passes its path). Its own file so the render script can import it without Electron.
export const ACCOUNT_SIGNED_OUT_FILE = ".account-signed-out";

/** The marker a lease scene writes in the render folder while it is drawn ("running" or "paused"); the fake engine's
 *  `main.get` reads it (scripts/render.ts passes its path). */
export const LEASE_FILE = ".lease";

/** The marker a scene with Juniper at a computer writes in the render folder while it is drawn: how she uses it (`ComputerScene`). The fake engine's `screen.works` and
 *  `screen.work` read it. */
export const COMPUTER_FILE = ".computer";
/** `waiting`: no picture yet; `looked`: with one; `here`: on this computer itself; `browser`: a browser of its own; `held`: the person has it here; `other`: on their iPad. */
export type ComputerScene = "waiting" | "looked" | "here" | "browser" | "held" | "other";

/** The marker a scene of a question answered, or of what stands under the person's last message, writes in the render folder while it is drawn: what Juniper's
 *  conversation is then (`TalkScene`), written afresh each time. Once her question is answered she thinks, and says the next thing. */
export const TALK_FILE = ".talk";
/** `thinks`: after a message of the person's; `asks-edge`: that message is the last of a full block, and her question the first of the next one;
 *  `pick`, `several`: a question with one pick, or as many as they like; `own`: one they answer in their own words. */
export type TalkScene = "thinks" | "asks-edge" | "pick" | "several" | "own";

/** The marker a scene with its own set of waiting cards writes in the render folder (`CardSet`); the render script watches it and has the fake
 *  engine raise and resolve cards to match (so every scene draws the same way in a run of one scene and in a full run). */
export const CARD_SET_FILE = ".card-set";
/** `three`, `long`: the strip's. `start`: Juniper asks to start a coding agent; `start-old`: the same as an engine without the card's words
 *  sent it; `readme`: the README world's one card; `none`: no card waits; `cloud-`: no card, but MOSS Cloud with nobody signed in to an account, signed in and off, and on, or with a key saved for Gemini that Claude on Google Cloud can use; `invented`: a card of a kind, fields, shapes and an answer no build has heard of. */
export const CARD_SETS = ["default", "fails-memory", "fails-start", "fails-stopped", "fails-moved", "three", "long", "offline", "retention", "start", "start-old", "invented", "app", "unlock", "macos", "wanted", "wanted-plugin", "added-plugin", "added-two", "connect", "connected", "start-model", "edit-bot", "proxy", "bot-lan", "bot-lan-edit", "agent", "cloud-out", "cloud-off", "cloud-on", "cloud-google", "warnings", "answered", "readme", "none"] as const;
export type CardSet = (typeof CARD_SETS)[number];
/** Why a turn on the local model failed (`fails-`): the engine's sentence for each, by the runtime's words for it. */
export const LOCAL_FAILURES = { memory: "not enough free memory for the local model", start: "The local model took too long to start", stopped: "The local model stopped while it was answering", moved: "The local model's files were moved or deleted" } as const;
export type LocalFailure = keyof typeof LOCAL_FAILURES;

/** The marker a scene of the local model's download writes in the render folder: where the files stand; the fake engine's settings follow it. */
export const LOCAL_FILES_FILE = ".local-files";
export const LOCAL_FILES = ["waiting", "battery", "coming", "paused", "no-room", "here", "removed", "off", "folder", "proxy", "tight", "beside"] as const;
export type LocalFiles = (typeof LOCAL_FILES)[number];

/** The marker the long-model scene writes in the render folder while it is drawn: the fake engine's `models.list` then names Juniper's
 *  model with a title of about 140 characters (scripts/render.ts passes its path). */
export const LONG_MODELS_FILE = ".long-models";

/** The marker the idle-draw measure writes in the run's folder when switching one bot to `working` (test-runs.ts / ui.test.ts). */
export const IDLE_WORK_FILE = ".idle-work";

/** The fake engine changes Maple's turn after the reader scrolls up. */
export const TURN_FILE = ".conversation-turn";

/** The fake engine holds the scan step until the comparison scene. */
export const PAIR_SCAN_FILE = ".pair-scan";
/** The scene shows Cobalt's conversation with replies, reactions, a corrected message and one the bot took back; the file is there while it does. */
export const REPLIES_FILE = ".replies";
