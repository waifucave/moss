// MOSS's one preload, in every frame of its window (sandboxed, in an isolated world). It gives MOSS's own page
// (`moss-app://app/`, top frame only) the fixed bridge of shared/view.ts `MossBridge`, and a sealed card's frame
// (`moss-sealed://card/…`) its own channel. Each built-in editor frame has a separate bridge for its plugin.
// There is no generic call on the window bridge: the page can ask
// only for what the bridge lists, and nothing it can reach answers a card or signs.
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { EditorPort } from "../shared/editors";
import type { FigurePort } from "../shared/figures";
import { readDrop } from "./dropped";
import { atRoot } from "./at-root";
import type { Attached, MossBridge, MossView, Message, PictureFrameView, ShowWhat, ShownFile } from "../shared/view";

const where = location.protocol;

// Only the isolated editor receives the calls of its own plugin. Main identifies the frame.
if (where === "moss-editor:" && window.parent === window.top && window !== window.top) {
  const editor: EditorPort = {
    info: () => ipcRenderer.invoke("moss:editor-info"),
    api: (method, params) => ipcRenderer.invoke("moss:editor-api", method, params, navigator.userActivation.isActive),
    event: receive => { ipcRenderer.on("moss:editor-event", (_e, method, params) => receive(method, params)); },
    placed: id => ipcRenderer.invoke("moss:editor-placed", id),
    held: value => ipcRenderer.send("moss:editor-held", value),
    closing: receive => { ipcRenderer.on("moss:editor-closing", () => receive()); },
    place: (name, extension) => ipcRenderer.invoke("moss:editor-place", name, extension),
  };
  contextBridge.exposeInMainWorld("editor", editor);
}

// The document a bot's character is drawn in (figures.ts): its plugins' calls, and whether anyone can see the window. Main identifies the frame.
if (where === "moss-figure:" && window.parent === window.top && window !== window.top) {
  const figure: FigurePort = {
    info: () => ipcRenderer.invoke("moss:figure-info"),
    api: (plugin, method, params) => ipcRenderer.invoke("moss:figure-api", plugin, method, params),
    event: receive => { ipcRenderer.on("moss:figure-event", (_e, plugin, method, params) => receive(plugin, method, params)); },
  };
  contextBridge.exposeInMainWorld("figure", figure);
  for (const [channel, attribute] of [["moss:window-paused", "data-moss-paused"], ["moss:window-resting", "data-moss-resting"]] as const) {
    const mark = atRoot(document, on => {
      document.documentElement.toggleAttribute(attribute, on === true);
      document.dispatchEvent(new Event("moss:visibilitychange"));
    });
    ipcRenderer.on(channel, (_e, on: unknown) => mark(on));
  }
}

// The trusted pointer-down report (§5.5): in every frame, a trusted pointerdown in this frame's own document is reported
// to the main process, which saw the press itself come to the window and binds the report to the sending frame. No
// payload: a page's script can neither call it nor make the event trusted. Capture phase, on the window, so no page stops
// it first.
window.addEventListener("pointerdown", (event) => {
  if (!event.isTrusted) return;
  ipcRenderer.send("moss:press-seen");
}, { capture: true });

// The talk key (Ctrl+Shift+Space) is MOSS's main process's (voice.ts): main reads it in its own before-input-event, and
// here, in every frame, it is kept from the page (capture phase, before any page listener), so it never types a space.
const keepTalkKey = (event: KeyboardEvent): void => {
  if (event.isTrusted && event.code === "Space" && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
};
window.addEventListener("keydown", keepTalkKey, { capture: true });
window.addEventListener("keypress", keepTalkKey, { capture: true });

function listen<T extends unknown[]>(channel: string, fn: (...args: T) => void): () => void {
  const handler = (_event: unknown, ...args: unknown[]) => fn(...(args as T));
  ipcRenderer.on(channel, handler);
  return () => { ipcRenderer.removeListener(channel, handler); };
}

if (where === "moss-app:" && location.host === "app" && window.top === window && location.hash === "#menu") {
  document.addEventListener("DOMContentLoaded", () => {
    if (process.argv.includes("--moss-solid-panel")) document.documentElement.classList.add("solid-panel");
    if (process.platform === "linux") document.documentElement.style.opacity = "0";
  }, { once: true });
  if (process.platform === "linux") ipcRenderer.on("moss:panel-alpha", (_, alpha: number) => {
    document.documentElement.style.opacity = String(alpha);
  });
}

/** Which file the window means, without its preview picture. */
const named = ({ bot, name, seq, n, path, library }: ShownFile): Record<string, unknown> => ({ bot, name, seq, n, path, library });
/** Closes the file's tab in front of the chat. */
let closeFile: (() => void) | undefined;

if (where === "moss-app:" && location.host === "app" && window.top === window) {
  if (process.argv.includes("--moss-system-frame")) atRoot(document, () => { document.documentElement.dataset.systemFrame = ""; })(true);
  ipcRenderer.on("moss:close-file", () => closeFile?.());
  // What is behind the window's page (window-plan.ts): the system's material or nothing. The page goes see-through (its
  // list and bars take the glass) only while `data-translucent` is on the root, so it is set before the first paint and
  // follows main's word after.
  const markMaterial = atRoot(document, material => {
    document.documentElement.toggleAttribute("data-translucent", material === "vibrancy" || material === "acrylic");
  });
  listen<[string]>("moss:material", markMaterial);
  markMaterial(ipcRenderer.sendSync("moss:material"));
  // The app draws without graphics, where a blur lets the sharp page through: the page's bars are opaque.
  const markOpaque = atRoot(document, opaque => {
    document.documentElement.toggleAttribute("data-opaque", opaque === true);
  });
  listen<[boolean]>("moss:opaque", markOpaque);
  markOpaque(ipcRenderer.sendSync("moss:opaque"));
  const markPaused = atRoot(document, paused => {
    const on = paused === true;
    const prev = document.documentElement.hasAttribute("data-moss-paused");
    document.documentElement.toggleAttribute("data-moss-paused", on);
    if (prev !== on) document.dispatchEvent(new Event("moss:visibilitychange"));
  });
  listen<[boolean]>("moss:window-paused", markPaused);
  markPaused(ipcRenderer.sendSync("moss:window-paused-now"));
  const bridge: MossBridge = {
    menuDraft: bot => ipcRenderer.invoke("moss:menu-draft", { bot }),
    menuPreferences: change => ipcRenderer.invoke("moss:menu-preferences", change),
    menuAction: action => "stopWork" in action ? ipcRenderer.invoke("moss:menu-action", action) : ipcRenderer.send("moss:menu-action", action),
    guideStep: (step) => ipcRenderer.invoke("moss:guide-step", { step }),
    view: () => ipcRenderer.invoke("moss:view"),
    onView: (fn) => listen<[MossView]>("moss:view", fn),
    showing: (page) => ipcRenderer.send("moss:showing", page),
    pendingShow: () => ipcRenderer.invoke("moss:show-pending"),
    onShow: (fn) => listen<[ShowWhat]>("moss:show", fn),
    conversation: (bot, before) => ipcRenderer.invoke("moss:conversation", { bot, ...(before !== undefined ? { before } : {}) }),
    onMessage: (fn) => listen<[string, Message]>("moss:message", fn),
    onConversationReset: (fn) => listen<[string]>("moss:conversation-reset", fn),
    react: (bot, message, emoji, piece, words) => ipcRenderer.invoke("moss:react", { bot, message, emoji, ...(piece !== undefined ? { piece } : {}), ...(words !== undefined ? { words } : {}) }),
    replyThread: (bot, message) => ipcRenderer.invoke("moss:reply-thread", { bot, message }),
    pageOpen: (bot, callId) => ipcRenderer.invoke("moss:page-open", { bot, callId }),
    pageRequest: (bot, callId, message, src) => ipcRenderer.invoke("moss:page-request", { bot, callId, message, src }),
    pageClose: (src) => ipcRenderer.send("moss:page-close", { src }),
    send: (bot, text, images, files, about, replyTo, on) => ipcRenderer.invoke("moss:send", { bot, text, ...(about !== undefined ? { about: named(about) } : {}), ...(images !== undefined ? { images } : {}), ...(files !== undefined ? { files } : {}), ...(replyTo !== undefined ? { replyTo } : {}), ...(on !== undefined ? { on } : {}) }),
    handFile: (bot, file) => ipcRenderer.invoke("moss:hand-file", { bot, file: named(file) }),
    onHanded: (fn) => listen<[string, Attached[], string | undefined]>("moss:handed", fn),
    openShown: (file, action) => ipcRenderer.invoke("moss:open-shown", { file: named(file), action }),
    libraryPreview: (id) => ipcRenderer.invoke("moss:library-preview", { id }),
    editorCatalogue: () => ipcRenderer.invoke("moss:editor-catalogue"),
    editorOpen: (file, mode) => ipcRenderer.invoke("moss:editor-open", { file: named(file), mode }),
    figureOpen: (bot, have, still, small) => ipcRenderer.invoke("moss:figure-open", { bot, have, still, small }),
    figureClose: (src) => ipcRenderer.send("moss:figure-close", { src }),
    editorClose: (src) => ipcRenderer.send("moss:editor-close", { src }),
    fileLook: (file) => ipcRenderer.invoke("moss:file-look", { file: named(file) }),
    libraryPage: (id) => ipcRenderer.invoke("moss:library-page", { id }),
    dragOut: (file, start) => ipcRenderer.invoke("moss:drag-out", { file: named(file), start }),
    fileInFront: (close) => { closeFile = close; ipcRenderer.send("moss:file-in-front", { front: close !== undefined }); },
    pickAttachments: () => ipcRenderer.invoke("moss:pick-attachments"),
    releaseAttachments: (ids) => ipcRenderer.send("moss:release-attachments", { ids }),
    dropAttachments: async (dropped) => {
      const items = await readDrop(dropped, (f) => webUtils.getPathForFile(f));
      return Array.isArray(items) ? ipcRenderer.invoke("moss:drop-attachments", { items }) : items;
    },
    createBot: (name, model, face, effort, instructions) => ipcRenderer.invoke("moss:create-bot", { name, ...(instructions ? { instructions } : {}), ...(effort ? { effort } : {}), ...(face ? { face } : {}), ...(model !== undefined ? { model } : {}) }),
    placeBot: (bot, to) => ipcRenderer.invoke("moss:place-bot", { bot, pinned: to.pinned, index: to.index }),
    pinBot: (bot, pinned) => ipcRenderer.invoke("moss:pin-bot", { bot, pinned }),
    markRead: (bot) => ipcRenderer.send("moss:mark-read", { bot }),
    routines: (bot) => ipcRenderer.invoke("moss:routines", { bot }),
    routineStarts: (bot) => ipcRenderer.invoke("moss:routine-starts", { bot }),
    connectPart: (plugin) => ipcRenderer.invoke("moss:connect-part", { plugin }),
    routineInstructions: (bot, id) => ipcRenderer.invoke("moss:routine-instructions", { bot, id }),
    runRoutine: (id) => ipcRenderer.invoke("moss:run-routine", { id }),
    copyRoutineAddress: (bot, id, again) => ipcRenderer.invoke("moss:copy-routine-address", { bot, id, again }),
    removeRoutine: (bot, id) => ipcRenderer.invoke("moss:remove-routine", { bot, id }),
    createRoutine: (bot, routine) => ipcRenderer.invoke("moss:create-routine", { bot, routine }),
    editRoutine: (bot, id, patch) => ipcRenderer.invoke("moss:edit-routine", { bot, id, patch }),
    memory: (bot) => ipcRenderer.invoke("moss:memory", { bot }),
    memoryFile: (bot, path) => ipcRenderer.invoke("moss:memory-file", { bot, path }),
    pictures: (bot) => ipcRenderer.invoke("moss:pictures", { bot }),
    openPicture: (id) => ipcRenderer.invoke("moss:picture-open", { id }),
    closePicture: (id) => ipcRenderer.send("moss:picture-close", { id }),
    onPictureFrame: (fn) => listen<[PictureFrameView]>("moss:picture-frame", fn),
    cardFrame: (cardId, place) => ipcRenderer.invoke("moss:card-frame", { cardId, place }),
    onCardPaint: (fn) => listen<[string]>("moss:card-painted", fn),
    onCardHeight: (fn) => listen<[string, number, ("box" | "bell")?]>("moss:card-height", fn),
    onCardSaid: (fn) => listen<[string, string]>("moss:card-said", fn),
    talk: (phase, bot) => ipcRenderer.send("moss:talk", { phase, bot }),
    openMicrophoneSettings: () => ipcRenderer.invoke("moss:open-microphone-settings"),
    plugins: () => ipcRenderer.invoke("moss:plugins"),
    setAvailability: (server, tool, availability) => ipcRenderer.invoke("moss:set-availability", { server, tool, availability }),
    addPlugin: (from) => ipcRenderer.invoke("moss:add-plugin", from),
    settings: () => ipcRenderer.invoke("moss:settings"),
    botSettings: (bot) => ipcRenderer.invoke("moss:bot-settings", { bot }),
    setBotSetting: (bot, pluginId, key, value) => ipcRenderer.invoke("moss:set-bot-setting", { bot, pluginId, key, value }),
    setLevel: (computer, level) => ipcRenderer.invoke("moss:set-level", { computer, level }),
    settingsCall: (method, params) => ipcRenderer.invoke("moss:settings-call", { method, params }),
    setAttachMode: (mode) => ipcRenderer.invoke("moss:set-attach-mode", { mode }),
    retryEngine: () => ipcRenderer.invoke("moss:retry-engine"),
    installUpdate: () => ipcRenderer.invoke("moss:install-update"),
    setBotToolType: (bot, value) => ipcRenderer.invoke("moss:set-bot-tool-type", { bot, value }),
    setBotLan: (bot, on) => ipcRenderer.invoke("moss:set-bot-lan", { bot, on }),
    appearance: () => ipcRenderer.invoke("moss:appearance"),
    appIcon: () => ipcRenderer.invoke("moss:app-icon"),
    setAppIcon: (choice) => ipcRenderer.invoke("moss:set-app-icon", { choice }),
    setAppearance: (theme) => ipcRenderer.invoke("moss:set-appearance", { theme }),
    notifications: () => ipcRenderer.invoke("moss:notifications"),
    setNotification: (key, on) => ipcRenderer.invoke("moss:set-notification", { key, on }),
    submitSecret: (request, value) => ipcRenderer.invoke("moss:secret-submit", { request, value }),
    pairBegin: () => ipcRenderer.invoke("moss:pair-begin"),
    pairJoin: (code) => ipcRenderer.invoke("moss:pair-join", { code }),
    pairCancel: () => ipcRenderer.invoke("moss:pair-cancel"),
    removeDevice: (id) => ipcRenderer.invoke("moss:remove-device", { id }),
    setPermission: (server, tool, permission) => ipcRenderer.invoke("moss:set-permission", { server, tool, permission }),
    signIn: (pluginId, index, key, then) => ipcRenderer.invoke("moss:sign-in", { pluginId, index, ...(key !== undefined ? { key } : {}), ...(then !== undefined ? { then } : {}) }),
    signOut: (pluginId, index) => ipcRenderer.invoke("moss:sign-out", { pluginId, index }),
    renewHere: (id) => ipcRenderer.invoke("moss:renew-here", { id }),
    accountSignIn: (provider) => ipcRenderer.invoke("moss:account-sign-in", { provider }),
    accountSignOut: () => ipcRenderer.invoke("moss:account-sign-out"),
    botRecord: (id) => ipcRenderer.invoke("moss:bot-record", { id }),
    botInstructions: (id) => ipcRenderer.invoke("moss:bot-instructions", { id }),
    editBot: (id, patch) => ipcRenderer.invoke("moss:edit-bot", { id, patch }),
    archiveBot: (id) => ipcRenderer.invoke("moss:archive-bot", { id }),
    deleteBot: (id) => ipcRenderer.invoke("moss:delete-bot", { id }),
    deleteConversation: (bot) => ipcRenderer.invoke("moss:delete-conversation", { bot }),
    deleteAccount: () => ipcRenderer.invoke("moss:delete-account"),
    eraseEverything: () => ipcRenderer.invoke("moss:erase-everything"),
    archivedBots: () => ipcRenderer.invoke("moss:archived-bots"),
    restoreBot: (id) => ipcRenderer.invoke("moss:restore-bot", { id }),
    retry: (bot, action) => ipcRenderer.invoke("moss:retry", { bot, action }),
    answer: (bot, callId, answers, notes) => ipcRenderer.invoke("moss:answer", { bot, callId, answers, ...(notes !== undefined ? { notes } : {}) }),
    skipQuestion: (bot, callId) => ipcRenderer.invoke("moss:skip-question", { bot, callId }),
    stop: (bot) => ipcRenderer.invoke("moss:stop", { bot }),
    stopScreenWork: (bot) => ipcRenderer.invoke("moss:stop-screen-work", { bot }),
    enlarge: () => ipcRenderer.send("moss:enlarge", {}),
    codingSessions: ids => ipcRenderer.invoke("moss:coding-sessions", { ids }),
    botAgents: bot => ipcRenderer.invoke("moss:bot-agents", { bot }),
    openCodingSession: id => ipcRenderer.invoke("moss:open-coding-session", { id }),
    showPlaces: places => ipcRenderer.invoke("moss:show-places", { places }),
    streetTiles: (z, x, y) => ipcRenderer.invoke("moss:street-tiles", { z, x, y }),
    openLink: (url) => ipcRenderer.invoke("moss:open-link", { url }),
    openReplyFile: (bot, seq, n, action) => ipcRenderer.invoke("moss:open-reply-file", { bot, seq, n, action }),
    pictureInput: (kind) => ipcRenderer.send("moss:picture-input", { kind }),
    takeOver: {
      tab: (pictureId) => ipcRenderer.invoke("moss:take-tab", { pictureId }),
      onHeld: (fn) => listen<[string, boolean]>("moss:take-held", fn),
      input: (tab, events) => ipcRenderer.send("moss:take-input", { tab, events }),
      giveBack: (tab) => ipcRenderer.invoke("moss:take-give-back", { tab }),
    },
    work: {
      works: () => ipcRenderer.invoke("moss:work-list", {}),
      picture: (who, computer, after) => ipcRenderer.invoke("moss:work-picture", { who, computer, after }),
      changed: (fn) => listen("moss:work-changed", fn),
      take: (who, computer, stream) => ipcRenderer.invoke("moss:work-take", { who, computer, stream }),
      giveBack: (who, computer) => ipcRenderer.invoke("moss:work-give-back", { who, computer }),
    },
    remoteScreen: {
      environments: () => ipcRenderer.invoke("moss:screen-environments", {}),
      watch: (computer, display, main, codecs) => ipcRenderer.invoke("moss:screen-watch", { computer, display, main, codecs }),
      write: (session, bytes) => ipcRenderer.invoke("moss:screen-write", { session, bytes }),
      consumed: (session, bytes) => ipcRenderer.send("moss:screen-consumed", { session, bytes }),
      stop: (session) => ipcRenderer.invoke("moss:screen-stop", { session }),
      onData: (fn) => listen<[string, Uint8Array]>("moss:screen-data", fn),
      onEnd: (fn) => listen<[string, string]>("moss:screen-end", fn),
    },
    models: () => ipcRenderer.invoke("moss:models"),
    setup: () => ipcRenderer.invoke("moss:setup"),
    setupProviders: () => ipcRenderer.invoke("moss:setup-providers"),
    openTerms: (pluginId) => ipcRenderer.invoke("moss:open-terms", { pluginId }),
    setDefaultModel: (model) => ipcRenderer.invoke("moss:set-default-model", { model }),
    skipSetup: () => ipcRenderer.invoke("moss:skip-setup"),
    sandbox: () => ipcRenderer.invoke("moss:sandbox"),
    setUpSandbox: () => ipcRenderer.invoke("moss:sandbox-setup"),
    screenGrants: () => ipcRenderer.invoke("moss:screen-grants"),
    askScreenGrants: () => ipcRenderer.invoke("moss:screen-ask"),
    cliPath: () => ipcRenderer.invoke("moss:cli-path"),
    version: () => ipcRenderer.invoke("moss:version"),
    setCliPath: (on) => ipcRenderer.invoke("moss:cli-path-set", { on }),
    relay: () => ipcRenderer.invoke("moss:relay"),
    setRelay: (choice) => ipcRenderer.invoke("moss:set-relay", { choice }),
    noticesSeen: (id) => ipcRenderer.invoke("moss:notices-seen", id === undefined ? {} : { id }),
    noticesDismiss: (id) => ipcRenderer.invoke("moss:notices-dismiss", id === undefined ? {} : { id }),
    reviewFolder: (id) => ipcRenderer.invoke("moss:review-folder", { id }),
  };
  contextBridge.exposeInMainWorld("moss", bridge);
} else if (where === "moss-sealed:" && location.host === "card") {
  // A sealed frame's page: the token is its own (a single-use channel MOSS's store minted), and its answer goes back
  // through MOSS's main process's own press path (press.ts), signed there with MOSS's answer key.
  const token = new URLSearchParams(location.search).get("token") ?? "";
  // The frame can finish loading before Chromium paints any of its content.
  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes.includes("paint")) {
    const paint = new PerformanceObserver(entries => {
      if (!entries.getEntriesByName("first-contentful-paint").length) return;
      paint.disconnect();
      ipcRenderer.send("moss:sealed-painted", { token });
    });
    paint.observe({ type: "paint", buffered: true });
  }
  contextBridge.exposeInMainWorld("mossSealed", {
    answer: (option: string, children?: readonly string[], press?: unknown, unlock?: unknown) => ipcRenderer.invoke("moss:sealed-answer", { token, option, children, press, ...(unlock !== undefined ? { unlock } : {}) }),
    visible: (visible: boolean) => void ipcRenderer.send("moss:sealed-visible", { token, visible }),
    fresh: (seen: boolean, ms: number, press?: unknown) => void ipcRenderer.send("moss:sealed-fresh", { token, seen, ms, press }),
    pressed: (what: string, press?: unknown) => void ipcRenderer.send("moss:sealed-press", { token, what, press }),
    size: (height: number) => void ipcRenderer.send("moss:sealed-size", { token, height }),
    ticked: (children: readonly string[]) => void ipcRenderer.send("moss:sealed-ticks", { token, children }),
    review: (peek?: boolean) => ipcRenderer.invoke("moss:sealed-review", { token, ...(peek === true ? { peek: true } : {}) }),
  });
}
