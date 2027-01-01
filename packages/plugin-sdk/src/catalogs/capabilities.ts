// The capability catalog (spec §5.4 "Capabilities", §5.6). Each capability gates a fixed set of plugin-API calls and
// live events (`api-calls.ts`); without it, those calls don't exist for that plugin. Capabilities gate the plugin API
// only: they are not containment (§5.6 "The guards"). Versioned with `engines.moss`.
import { isPluginId } from "@waifucave/moss-protocol";

export interface CapabilityInfo {
  /** The name as a manifest lists it; `call:` and `network:` take an argument. */
  readonly name: string;
  /** What it lets the plugin do (§5.4's table). */
  readonly lets: string;
  /** What the OK says about it (§5.6), in English; trusted packs translate it under `moss.capability.<name>`. */
  readonly ok: string;
  /** The OK words it specially (§5.4: "controls the screen…", "restyles approval cards", "hears what you say to your bots…"):
   *  a risky capability, whose `ok` line says the risk in plain words. Any plugin may ask for any capability (the owner,
   *  2026-11-15: "Yes, all with a warning"); the OK card is the gate. */
  readonly warns: boolean;
}

export const CAPABILITIES: readonly CapabilityInfo[] = [
  { name: "conversation.read", lets: "Read every bot's conversations and follow them live (there is no per-bot grant yet); sealed card fields never reach it", ok: "reads your conversations with all your bots", warns: false },
  { name: "conversation.post", lets: "Leave any bot or session a note, which only it reads, or send it a message, one from outside too, with who wrote it (there is no per-bot grant yet); a turn it starts is the plugin's, never the user's", ok: "leaves notes and sends messages to any of your bots and sessions", warns: false },
  { name: "memory.read", lets: "Read bots' memories", ok: "reads your bots' memories", warns: false },
  { name: "bots.read", lets: "Read the list of every bot and their settings (there is no per-bot grant yet)", ok: "sees all your bots and their settings", warns: false },
  { name: "routines.read", lets: "Read the list of routines and their runs", ok: "sees your routines and their runs", warns: false },
  { name: "computers.read", lets: "Read the environment registry: each environment's folders, level and state", ok: "sees your environments, their folders and levels", warns: false },
  { name: "computers.control", lets: "Take and release holds and the user-working mark, learn where MOSS's windows are, and say when an action is running", ok: "controls the screen and input of your environments", warns: true },
  /** Not in §5.4's table: added at M0 (review S16). */
  { name: "devices.read", lets: "Read the user's devices: their names, kinds, links, which one is the main, and which are online", ok: "sees your devices", warns: false },
  /** Pairing and removing the user's own devices from a plugin's frame (Settings' Devices page). It changes who may reach the engine, so
   *  every change stays the user's own press in the frame, and adding or removing a device is still the engine's sealed card (spec §5.5,
   *  §8.1); the capability only opens the calls and the pairing's steps (which step a pairing is at and the other device's name, of any pairing on this computer: the engine cannot tell which part began one, as the door calls as the user). The part never gets the four words, and cannot confirm: the engine raises the add card itself and draws the four words on it. Any plugin may ask; the OK card says so. */
  { name: "devices.manage", lets: "On the user's own press in its frame: show a pairing code or enter one, see the step and the other device's name of any pairing on this environment, and ask to remove a device; adding a device or removing one is a sealed card the user answers, which the part cannot answer and, for an add, cannot even confirm", ok: "starts a pairing and asks to remove your devices when you press its controls, and sees how each pairing is going and the other device's name (adding or removing a device still asks on MOSS's own card, which shows the four words itself: the plugin never sees them)", warns: true },
  /** Choosing the relay the user's devices connect through (§8.3). Its own capability, apart from `devices.manage`: a relay of someone's
   *  choosing sees which of the user's devices are online and from which addresses, which pairs talk and how much, can report a false
   *  public address and can drop traffic (never what the devices say: that stays end-to-end encrypted). The user's own press in the
   *  part's frame, applied at once; reading the choice is the same capability. Any plugin may ask; the OK card says so. */
  { name: "devices.relay", lets: "On the user's own press in its frame: read which relay the devices connect through, and choose n0's public relays, a relay server of its own choosing (an https address) or none; the relay it chooses sees which of the user's devices are online and from which addresses, which pairs talk and how much, can report a wrong public address and can drop traffic, though never what the devices say", ok: "chooses which relay your devices connect through when you press its controls: a relay sees which of your devices are online and from where, which of them talk to each other and how much, and can cut them off, but not read what they say", warns: true },
  /** The owner's ruling of 2026-11-17 (no plugin has a bot): a plugin's own cards are the ones its own tools' calls raised, in any
   *  session or bot's turn, and its moved bot's; the core names them on the card (`ownedBy`). */
  { name: "approvals", lets: "Hear which of the cards its own tools' calls raised are pending (in any session or bot's turn), never their text, and place their sealed frames", ok: "shows approval cards for its own tools", warns: true },
  /** Lane G's F4 (the owner's ruling of 2026-11-15: nothing that only one plugin uses). What MOSS's own parts do for every card, any
   *  plugin may do behind its OK card: with `approvals`, hear every pending card's meta (not only its own bot's, and the cards that
   *  have no bot: a plugin's OK, a change from Settings) and place their sealed frames, with the `card.*` look of its own. The
   *  sealed rules (the checks on a press, the page's own visibility and open-delay) do not move, and the card's words never reach it. */
  { name: "approvals.all", lets: "Needs `approvals` too: hear the meta of every pending card, not only its own tools' (a plugin's OK card, a change from Settings), place their sealed frames in a surface of its own, and give each the look of its own `card.*` tokens; the card's words never reach it and the press stays the sealed frame's own", ok: "shows all your approval cards, whichever bot or plugin asks, and takes your yes or no on them", warns: true },
  /** The user's own words as the user: what the Dispatch pill does, behind a call any plugin's part may make. */
  { name: "user.send", lets: "Send text the part chooses to any bot, any session (coding sessions too) or any `pill.target` entry, as the user, on any real click or key press inside its own frames (`useUserSend`); one send for one press, or one send after a press the app saw held and released, within 30 s of the release (hold-to-talk), the release of its own held key binding (`commands[].hold`) included, wherever the window's focus was; or, on one press, open a talk to one session (`useTalk`): until it ends its host half sends that session what it hears the user say (`talks`), as the user", ok: "sends messages to your bots and sessions as you, with text it chooses, when you click or press a key in its window, or press its own key anywhere in MOSS Code's window, or up to 30 seconds after you let go; and, while a talk you opened with a press is on, sends that one session what it hears you say", warns: true },
  /** A window that floats: the pill's level. */
  { name: "overlay", lets: "Open surfaces (`app.surface` entries) that float above every other window on every desktop, over the menu bar and full-screen apps, as large as the screen (`alwaysOnTop`); without it a surface is an ordinary window level, at most 800 by 600", ok: "shows windows on top of everything else on your screen", warns: true },
  /** A line in the menu-bar (tray) menu. */
  { name: "tray", lets: "Add items to MOSS's menu-bar (tray) menu (`app.tray` entries): one that hides and shows a surface of its own, or runs a command of its own", ok: "adds items to the menu in your menu bar", warns: false },
  /** The person's own app watching and driving another of their computers' screens: the engine offers the session's streams
   *  (`screen.remote/<session>/<viewer>`) and a part holding this opens them (`streams.fromEngine`, `streams.intoEngine`). The OK says it
   *  plainly: a view that shows another computer's screen sends what it is given and types for the person. */
  { name: "screen.remote", lets: "Read and write the streams of a screen session the person started on another of their environments (`streams.fromEngine`, `streams.intoEngine` on `screen.remote/<session>/<viewer>`, the viewer token its own window was given): the picture of that environment's display, and the clicks and keys sent to it", ok: "watches the screens of your other environments and clicks and types on them for you", warns: true },
  { name: "files", lets: "Read and write files through the folder tree, inside the fence", ok: "reads and writes files on your environments", warns: false },
  /** The controller's ruling after #345: the plugin-process fence leaves a session's project folders read-only to a
   *  plugin's hooks and stdio MCP servers; this lets them write there (never `.git/hooks`, `.git/config` or a
   *  credential file). Bundled plugins hold it the same way. */
  { name: "project.write", lets: "Let its hooks and stdio MCP servers change files in the session's working folders (never `.git/hooks`, `.git/config` or a credential file); without it, those folders are read-only to them", ok: "changes files in your working folders", warns: true },
  /** Any plugin may ask (the owner, 2026-11-15); the card says what it can see and do there. */
  { name: "browser", lets: "Drive the MOSS Browser on this environment. A host half: only the session whose tool call it serves, while that call is open, on that session's own tab, out of sight. A component the user can see: a live view for the person over every owner's tab here, the person's own signed-in tabs included; it lists them (address and title), shows, hides and hears them, and pictures the one its own view holds (live or paused), freely; it runs DevTools, navigates, opens or closes a tab, or pictures another, only right after the user's own press in it. A background part: nothing, not even the tab events. Never the person's other browsers", ok: "drives the MOSS Browser: a bot's own tab as its tool; its page sees every MOSS Browser tab on this environment, its address, title and picture, ones you opened yourself included, with no asking, and opens, closes and acts in tabs when you press its controls, signed in wherever you signed in there", warns: true },
  /** Not in §5.4's table: lane F's request for the terminal panel. Any plugin may ask (the owner, 2026-11-15); the daemon
   *  can't check that what a component sends came from the user's keys (review T1), so the card says it plainly. */
  { name: "terminal", lets: "Open terminals on the user's environments from a component (never on one at read-only), and resize, read and close its own: what a terminal runs is only what the user types or pastes into it, which the app hands over itself; no call of the plugin's writes to one", ok: "opens terminals on your environments that run what you type in them, as you, outside MOSS's sandbox, and sees what they show", warns: true },
  /** The window itself (`shell.*`): a plugin that draws its own bar, sidebar or controls in a bot's tab. Reads answer where the window is; acts are the user's own press and change only the window's place. */
  { name: "shell.read", lets: "Read where the window is: the tab showing, the sidebar's and panels' state, the sidebar's app buttons and how far the native window controls reach", ok: "sees which tab and panels are showing", warns: false },
  { name: "shell.control", lets: "Move the window's own parts when the user presses its controls: show a tab, a panel or the settings, fold the sidebar, open the bot's editor, drag the window; never a conversation, a card or a file", ok: "lets its own buttons move around MOSS's window", warns: false },
  { name: "plugins.install", lets: "Install plugins from the indexes and npm for the user to OK: each lands found, with its sealed OK card, and nothing it installs runs before that OK", ok: "downloads other plugins from the indexes and npm onto your environment, each waiting for your OK on its own card", warns: true },
  /** Events only (the controller's ruling for the Plugins page): `plugin_changed`, `plugin_removed`, `plugin_found` and
   *  `plugin_card_note` on a layer, ids and states and MOSS's own words, never a folder; no method or API call names
   *  it, so it opens nothing callable. */
  { name: "plugins.watch", lets: "Hear which plugins appear, change state or go (their ids and states only), and why a yes on a plugin's change card couldn't be done; it can call nothing", ok: "sees every plugin you have, whether it's on, and when you add or remove one", warns: true },
  { name: "usage.read", lets: "Read usage rows and plan readings", ok: "sees your usage and plan readings", warns: false },
  { name: "logs.read", lets: "Read MOSS's logs and every plugin's", ok: "reads MOSS's logs and every plugin's logs", warns: false },
  { name: "notify", lets: "Send the user a notification through the notifiers", ok: "sends you notifications", warns: false },
  /** Sound with no press from the user: its background part may start sound by itself, and it may take the device's speech
   *  turn (`device/speech`, one voice at a time). */
  { name: "audio", lets: "Play sound with no press from the user, even from a part kept in the background, and take the device's speech turn (`device/speech`) so it never talks over another plugin", ok: "can play sound at any time, even while no window of it shows", warns: true },
  /** The user's microphone for a plugin's own frames: `getUserMedia({ audio: true })` works in a frame of a plugin that holds it,
   *  and in no other plugin's. The system's own question still applies (the first time, on a Mac). Hold-to-talk is a plugin's
   *  own use of it (MOSS Voice's talk button), taking the device's microphone turn (`device/microphone`). */
  { name: "microphone", lets: "Open the user's microphone from its own frames (`getUserMedia({ audio: true })`), whenever its parts run, including a part kept in the background; the system's own permission still applies, and no other plugin's frame gets it", ok: "hears your microphone, also while no window of it shows", warns: true },
  /** F2 (the app's door for its parts, by capability; the controller's rulings of 2026-11-15): what the bundled Settings,
   *  Plugins page, bot editor, shell and composer do, any plugin may do behind its OK card. Each write is
   *  the user's own press in the holder's frame; what is on a sealed card today stays on one for every holder. */
  { name: "app.settings", lets: "Read MOSS's own settings (its look, theme, language, layout lists, and which plugin is active for each one-at-a-time job) and, on the user's own press in its frame, change the look, the theme, the language and which plugin does each job", ok: "reads MOSS Code's settings, and changes its window's look, language and which plugin does each job when you press its controls", warns: true },
  { name: "bots.edit", lets: "On the user's own press in its frame: change a bot's settings (its name, instructions, model, voice, and whether its browser may reach the home network), its tab's layout switches, and its own plugin's settings for that bot; open MOSS's own key dialog for that bot's keys (the key never passes the plugin); read the model list and MOSS's layout settings", ok: "changes your bots' settings when you press its controls: their names, instructions, models, voices and keys, and whether a bot's browser may reach your home network", warns: true },
  { name: "plugins.read", lets: "Read every plugin's record and manifest, its settings (a secret only as set or not), sign-ins, development folders, granted files, commands and notification mutes, and the plugin indexes; it can change nothing", ok: "sees every plugin you have, its settings and what it may do", warns: true },
  /** Carries `plugins.read` (`IMPLIED_CAPABILITIES`). */
  { name: "plugins.manage", lets: "On the user's own press in its frame: install (each landing behind its own OK card), remove, update, pin, restart and switch plugins on and off; add and remove indexes and development folders (a folder only from MOSS's own picker); sign plugins in and out (a key only in MOSS's own key dialog); change any plugin's settings (never a key); take back picked files; mute a plugin's notifications. A removal, an update, a sign-out and a renewal still ask on MOSS's sealed card", ok: "installs, removes, switches on and off and changes the settings and sign-ins of your plugins when you press its controls", warns: true },
  { name: "tools.permissions", lets: "Read and, on the user's own press in its frame, change what each plugin tool may do (always allow, ask, always block): every installed plugin's tools, MOSS's own bundled plugins' included, so a tool set to always allow then acts with no card; not MOSS's built-in shell and file tools. It can also take back the card rules saved for a bot", ok: "shows and changes, for each plugin tool, whether it may be used and whether it asks first, and can set any plugin's tools, MOSS's own plugins' included, to act without asking you, with no card (not MOSS's built-in shell and file tools)", warns: true },
  { name: "account.read", lets: "Read whether MOSS is signed in to an account, with which provider, and the account's id, name and email", ok: "sees the name and email of your MOSS account", warns: true },
  /** A composer's door to every plugin's commands: the command runs with the commanded plugin's own powers, never the caller's. */
  { name: "commands.run", lets: "From the composer it fills: list every running plugin's commands and, on the user's own press, run one as the user, with that plugin's own powers (a carded action still raises its card)", ok: "runs your plugins' commands as you when you press a key in it", warns: true },
  /** Reads by kind of data (spec revision 19, §3.6, G6; item 115's working names fixed by lane SP). `sessions.read` is the
   *  user's code sessions and nothing of bots'; `conversation.read` (above) is bots' conversations and nothing of code
   *  sessions from revision 19 on, and a grant OK'd before it reads no bot's conversation until the plugin asks again
   *  (the protocol's `grantReadsBots`). The feed and live pictures have one capability per kind. Not served yet (lane AF). */
  { name: "sessions.read", lets: "Read the user's code sessions and follow them live, and nothing of bots' conversations; sealed card fields never reach it", ok: "reads your code sessions", warns: false },
  /** For a plugin that keeps something for each session (a name, a letterbox) and has to know when one is over. */
  { name: "sessions.names", lets: "See which of the user's bots' and code sessions on this environment have the plugin: each one's id, name, kind, its bot, whether it is working, idle or has ended and when it was last used, and hear when one begins or ends; nothing of what is said or done in it", ok: "sees which of your bots' and code sessions there are, by name, and when each begins and ends, but nothing said in them", warns: false },
  /** Starting a code session (spec §9.4, lane MC; the controller's ruling of 2026-11-17): its own capability, never
   *  `user.send`'s. A part holding it starts a session with a coding agent only in a folder the person picked in the app's
   *  own dialog (a pick token), on the person's own press, with no prompt. */
  { name: "sessions.start", lets: "Start a session with a coding agent, on the user's own press, in a folder the user picked in the app's own dialog or one of the folders the user used recently (never a path the plugin names), with no words of the plugin's unless it also holds user.send; read the names of the folders the user used recently, with no click", ok: "starts sessions with a coding agent, in a folder you pick or one you used recently without asking you again, and sees the names of the folders you used recently", warns: true },
  /** Acting on a code session's work, each on the user's own press in its frame: its folder's branch (`session.switchBranch`),
   *  a pull request from it (`session.createPr`, `session.unlinkPr`), and its background tasks (`session.stopTask`, `session.clearTasks`). */
  { name: "sessions.work", lets: "On the user's own press in its frame: switch the branch of a code session's folder, push that branch and make a pull request from it with the user's own GitHub sign-in on that environment, and stop or clear the session's background tasks", ok: "switches a code session's branch, publishes it as a pull request with your GitHub sign-in, and stops its background tasks, when you press its controls", warns: true },
  /** The deletion lane: asking, on the user's own press in its frame, to delete one of the user's code sessions
   *  (`session.delete`). The deletion is the engine's sealed card, which the part can't answer. */
  { name: "sessions.delete", lets: "On the user's own press in its frame, ask to delete one of the user's code sessions; the deletion is a sealed card the user answers, which the part cannot answer", ok: "asks to delete your code sessions when you press its controls (MOSS's own card asks you first)", warns: true },
  /** The deletion lane: asking, on the user's own press in its frame, to delete the user's waifucave account
   *  (`account.delete`) or to erase everything MOSS keeps on this computer (`home.erase`). Each is the engine's sealed
   *  card, which the part can't answer. */
  { name: "data.delete", lets: "On the user's own press in its frame, ask to delete the user's account or to erase everything MOSS keeps on this environment (each is a sealed card the user answers, which the part cannot answer), start a sign-in to the user's account (Discord or Google, in the browser), or sign out of it", ok: "asks to delete your account or erase everything MOSS keeps here (MOSS's own card asks you first), starts signing in to your account, or signs you out, when you press its controls", warns: true },
  { name: "activity.read.sessions", lets: "Read the activity feed of the user's code sessions: each one's state (idle, listening, thinking, working, asking, stuck, done, asleep), its title (which a bot or the person wrote, and can come from the conversation) and the tool it works with; never the messages, a tool's arguments or a card's text", ok: "follows what your code sessions are doing: their titles, their states and which tool they are using", warns: false },
  { name: "activity.read.bots", lets: "Read the activity feed of every bot: each one's state (idle, listening, thinking, working, asking, stuck, done, asleep), its name and the tool it works with; never what was said, a tool's arguments or a card's text", ok: "follows what all your bots are doing: their names, their states and which tool they are using, never their words", warns: false },
  { name: "picture.read.sessions", lets: "Show the live pictures tools publish of their work in the user's code sessions (inert pixels, with the publisher's id): a computer-use tool's can show the user's own screen, a browser tool's a page the user is signed in to", ok: "shows live pictures of what tools are doing in your code sessions, which can include your own screen and pages you are signed in to", warns: true },
  { name: "picture.read.bots", lets: "Show the live pictures tools publish of every bot's work (inert pixels, with the publisher's id): a computer-use tool's can show the user's own screen, a browser tool's a page the user is signed in to", ok: "shows live pictures of what all your bots' tools are doing, which can include your own screen and pages you are signed in to", warns: true },
  { name: "browser.page", lets: "Read a page in a hidden tab of the built-in browser. A watch can use its bot’s sign-in on this environment. Bundled host halves only", ok: "opens pages in the background, with the bot’s sign-in when selected. The sites see your IP address", warns: true },
  { name: "tools.read", lets: "Call the tools of its own servers that only read, by itself, with the user's sign-in there, while they are at Always allow. Bundled host halves only", ok: "looks for something new in its own service by itself, with your sign-in, while a routine waits for it", warns: false },
  { name: "call:<plugin-id>", lets: "Run that plugin's commands", ok: "runs commands of {plugin}", warns: false },
  /** Lane A's web plugin (WebFetch): any public host, through the core's fetch with the web floors (public addresses
   *  only, the dangerous-domain list, a private address refused with no card, the audit log). Its components get no host from
   *  it. */
  { name: "network:public", lets: "Reach any public host, from its code through the core's fetch and from its programs through its proxy, with the web floors: ports 443 and 80, public addresses only (a private address is refused, with no card to allow it), the dangerous-domain list, no key, and the audit log", ok: "connects to any public website, from its code and from the programs it runs, through MOSS's web safeguards, so what you or your bots give it can leave your computer", warns: true },
  { name: "network:<host>", lets: "Reach that host through the core's fetch, which adds the plugin's own keys and tokens, and from the plugin's components, which reach no other host", ok: "connects to {host}", warns: false },
];

/** What holding a capability also gives: `plugins.manage` reads what it manages (`plugins.read`). The router reads a plugin's grants through `withImplied`. */
export const IMPLIED_CAPABILITIES: Readonly<Record<string, readonly string[]>> = { "plugins.manage": ["plugins.read"] };

/** `granted` and the capabilities they imply. */
export function withImplied(granted: readonly string[]): readonly string[] {
  const extra = granted.flatMap((c) => IMPLIED_CAPABILITIES[c] ?? []).filter((c) => !granted.includes(c));
  return extra.length === 0 ? granted : [...granted, ...extra];
}

/** Whether a plugin may reach any public host (`network:public`) through the core's fetch, which applies the web floors;
 *  `networkAllows` stays the allowlist for every other host. */
export function reachesPublicNetwork(capabilities: readonly string[]): boolean {
  return capabilities.includes("network:public");
}

/** The capabilities that take no argument. */
export const FIXED_CAPABILITIES: readonly string[] = CAPABILITIES.map((c) => c.name).filter((n) => !n.includes("<"));

export type ParsedCapability =
  | { kind: "fixed"; name: string }
  | { kind: "call"; plugin: string }
  /** `settings`: the setting keys the host names (`${setting:<key>}`, whole labels); the host then comes from them. */
  | { kind: "network"; host: string; port?: number; wildcard: boolean; settings?: readonly string[] };

const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME_RE = new RegExp(`^${LABEL}(\\.${LABEL})*$`);
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_RE = /^\[[0-9a-f:.]+\]$/;

/** The generic second-level labels registries sell names under (`co.uk`, `com.au`, `ne.jp`): `*.` over one of these
 *  and a two-letter country code would reach every site in that country's registry (review minor). */
const REGISTRY_LABELS = new Set(["ac", "co", "com", "edu", "go", "gob", "gouv", "gov", "int", "ltd", "me", "mil", "ne", "net", "nhs", "nom", "or", "org", "plc", "sch"]);

/** Whether a wildcard's domain is too wide to declare: a run of numbers (`*.0.0.1` would match an IPv4 address), or a
 *  registry suffix (`*.co.uk`). A single label never gets here. */
function wildcardTooWide(domain: string): boolean {
  const labels = domain.split(".");
  if (labels.every((l) => /^\d+$/.test(l))) return true;
  if (/^\d+$/.test(labels.at(-1)!)) return true;
  return labels.length === 2 && REGISTRY_LABELS.has(labels[0]!) && /^[a-z]{2}$/.test(labels[1]!);
}

/** Shared-hosting suffixes, from the Public Suffix List's private section (#187's review): anyone can get a name under
 *  them, so a host whose setting label sits under one would reach every tenant's site. A `${setting:}` host is refused
 *  there. */
export const SHARED_HOSTING_SUFFIXES: readonly string[] = [
  "github.io", "gitlab.io", "codeberg.page", "workers.dev", "pages.dev", "r2.dev", "trycloudflare.com", "vercel.app",
  "now.sh", "netlify.app", "netlify.com", "herokuapp.com", "herokudns.com", "appspot.com", "web.app", "firebaseapp.com",
  "cloudfront.net", "azurewebsites.net", "azurestaticapps.net", "cloudapp.net", "trafficmanager.net", "blogspot.com",
  "wordpress.com", "glitch.me", "onrender.com", "fly.dev", "deno.dev", "railway.app", "up.railway.app", "repl.co",
  "replit.app", "surge.sh", "ngrok.io", "ngrok-free.app", "ngrok.app", "loca.lt", "s3.amazonaws.com",
  "elasticbeanstalk.com", "amplifyapp.com", "translate.goog", "run.app", "web.val.run", "neocities.org",
];

/** Whether `domain` is a shared-hosting suffix or a name under one. */
export function underSharedHosting(domain: string): boolean {
  const d = domain.toLowerCase();
  return SHARED_HOSTING_SUFFIXES.some((s) => d === s || d.endsWith(`.${s}`));
}

/** A label that names one of the plugin's settings (lane A's ask): `bedrock-runtime.${setting:region}.amazonaws.com`. */
const SETTING_LABEL_RE = /^\$\{setting:([A-Za-z][A-Za-z0-9_.-]{0,63})\}$/;
/** What a setting's value must be where a host names it: one DNS label, so a setting can't move the host elsewhere. */
export const SETTING_HOST_LABEL_RE = new RegExp(`^${LABEL}$`);

/** Parses `network:<host>`'s argument: a name (lowercase), an IPv4 address or a bracketed IPv6 address, with `:port`
 *  if needed, or `*.` and a domain of at least two labels for its subdomains (§5.4), never one that ends in a number
 *  (an address) or is a registry suffix such as `co.uk`. A name's labels may name the plugin's settings,
 *  `${setting:<key>}`, never its secrets (lane A's ask): the host then comes from its settings, at least the last two
 *  labels are fixed, and each setting's value must be one label at run time (`resolveNetworkHost`). */
export function parseNetworkHost(arg: string): { host: string; port?: number; wildcard: boolean; settings?: readonly string[] } | null {
  if (arg.includes("${")) return parseSettingHost(arg);
  let rest = arg;
  let port: number | undefined;
  const portMatch = /^(.*):(\d{1,5})$/.exec(rest);
  if (portMatch && !(rest.startsWith("[") && !rest.includes("]:"))) {
    port = Number(portMatch[2]);
    if (port < 1 || port > 65535) return null;
    rest = portMatch[1]!;
  }
  let wildcard = false;
  if (rest.startsWith("*.")) {
    wildcard = true;
    rest = rest.slice(2);
    if (!HOSTNAME_RE.test(rest) || !rest.includes(".") || wildcardTooWide(rest)) return null;
    return { host: rest, wildcard, ...(port !== undefined ? { port } : {}) };
  }
  if (HOSTNAME_RE.test(rest) || IPV4_RE.test(rest) || IPV6_RE.test(rest)) return { host: rest, wildcard, ...(port !== undefined ? { port } : {}) };
  return null;
}

export function parseSettingHost(arg: string): { host: string; port?: number; wildcard: boolean; settings: readonly string[] } | null {
  let rest = arg;
  let port: number | undefined;
  const portMatch = /^(.*):(\d{1,5})$/.exec(rest);
  if (portMatch) {
    port = Number(portMatch[2]);
    if (port < 1 || port > 65535) return null;
    rest = portMatch[1]!;
  }
  const labels = rest.split(".");
  const settings: string[] = [];
  for (const label of labels) {
    const m = SETTING_LABEL_RE.exec(label);
    if (m) settings.push(m[1]!);
    else if (!new RegExp(`^${LABEL}$`).test(label)) return null;
  }
  // The domain stays the plugin's: its last two labels are fixed names, and not a registry suffix.
  if (settings.length === 0 || labels.length < 3) return null;
  const fixed = labels.slice(-2);
  if (fixed.some((l) => SETTING_LABEL_RE.test(l)) || wildcardTooWide(fixed.join("."))) return null;
  // Nor under a shared-hosting suffix: the labels after the last setting are the plugin's own domain.
  const lastSetting = labels.map((l) => SETTING_LABEL_RE.test(l)).lastIndexOf(true);
  if (underSharedHosting(labels.slice(lastSetting + 1).join("."))) return null;
  return { host: rest, wildcard: false, settings, ...(port !== undefined ? { port } : {}) };
}

/** A `network:` host with its settings filled in; undefined when a setting is unset or isn't one DNS label. */
export function resolveNetworkHost(host: string, setting: (key: string) => string | undefined): string | undefined {
  let bad = false;
  const out = host.split(".").map((label) => {
    const m = SETTING_LABEL_RE.exec(label);
    if (!m) return label;
    const v = setting(m[1]!)?.toLowerCase();
    if (v === undefined || !SETTING_HOST_LABEL_RE.test(v)) bad = true;
    return v ?? "";
  }).join(".");
  return bad ? undefined : out;
}

/** Parses a capability as a manifest lists it; null when it isn't one. */
export function parseCapability(text: string): ParsedCapability | null {
  if (FIXED_CAPABILITIES.includes(text)) return { kind: "fixed", name: text };
  if (text.startsWith("call:")) {
    const plugin = text.slice(5);
    // `call:<plugin-id>` names a top-level plugin and covers its children (§5.4).
    return isPluginId(plugin) ? { kind: "call", plugin } : null;
  }
  if (text.startsWith("network:")) {
    const parsed = parseNetworkHost(text.slice(8));
    return parsed ? { kind: "network", ...parsed } : null;
  }
  return null;
}

export function isCapability(text: string): boolean {
  return parseCapability(text) !== null;
}

/** Whether `host` (and `port`) is one of a plugin's `network:` hosts. A wildcard covers subdomains, not the domain
 *  itself; a host given without a port matches the URL scheme's default port only. A host that names settings counts
 *  with `setting`'s values filled in, and never without them. */
export function networkAllows(capabilities: readonly string[], host: string, port?: number, setting?: (key: string) => string | undefined): boolean {
  const h = host.toLowerCase();
  for (const cap of capabilities) {
    const p = parseCapability(cap);
    if (!p || p.kind !== "network") continue;
    if (p.port !== undefined ? p.port !== port : port !== undefined) continue;
    const declared = p.settings ? (setting ? resolveNetworkHost(p.host, setting) : undefined) : p.host;
    if (declared === undefined) continue;
    if (p.wildcard ? h.endsWith(`.${declared}`) : h === declared) return true;
  }
  return false;
}

/** The OK's phrase for a capability, in English. */
export function capabilityOkText(text: string): string | null {
  const p = parseCapability(text);
  if (!p) return null;
  if (p.kind === "call") return `runs commands of ${p.plugin}`;
  if (p.kind === "network") {
    const host = p.host.replace(/\$\{setting:([^}]+)\}/g, "<$1>");
    return `connects to ${p.wildcard ? "*." : ""}${host}${p.port !== undefined ? `:${p.port}` : ""}${p.settings ? " (from its settings)" : ""}`;
  }
  return CAPABILITIES.find((c) => c.name === p.name)!.ok;
}
