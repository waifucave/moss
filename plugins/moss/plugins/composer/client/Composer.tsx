// The composer: where the user writes to a bot. Enter sends, Shift+Enter starts a new line, Escape
// stops a running turn. A message sent while the bot is mid-turn interrupts it at once (spec §6.4).
// While no computer running the bot can be reached, the draft stays and sending waits.
//
// `onSend` runs inside the key press or click itself, never after an await or a timer: the app
// counts a send as the user's only while that event's activation is still fresh (spec §5.5).
//
// Layout: one line at rest (+, the text, the microphone, Send or Stop). With pictures, or once the words need a second line, the text
// takes the whole width and the buttons stand under it, until the box is empty again. Beneath the box: where the session works (its
// folder, its environment) at the start, the model and the approval level at the end. A menu stands on the box, over
// the conversation, and moves nothing in it. It opens while a card waits too and may lie over it: a sealed button takes no press while
// anything covers it (spec §5.5), and the card stands there as before once the menu is closed.
//
// The slash menu: a line that starts with `/` and a command name lists the running plugins' commands (the bot's own
// plugin's first) in the flow above the box. Focus stays in the text box (a combobox: the arrows move through the list,
// Enter runs the one picked with the rest of the line, Tab completes its name, Esc closes the list so Enter sends the line
// as a message); a click runs one too. A run goes to that command's plugin alone and never sends the line to the bot; its
// result or refusal shows as a row above the box.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { MenuPlace } from "./MenuPlace";
import { ChoiceMenu, type MenuItem, type MenuSection, effortName, LEVEL_WORDS, modelName, modelSections } from "@waifucave/moss-plugin-sdk/choice-menu";
import { UltraThinMaterial } from "@waifucave/moss-plugin-sdk/ui";
import { IconArrowUp, IconAttach, IconBack, IconBranch, IconCloud, IconCross, IconFile, IconFolder, IconImage, IconModel, IconMonitor, IconMoon, IconPhone, IconPlugins, IconPlus, IconPlusRow, IconServer, IconShield, IconSlash, IconStop } from "./icons";
import { ContextCard, Meter, percent } from "./ContextCard";
import { canSend, keyAction } from "./keys";
import { RESULT_MAX, slashLine } from "./slash";
import { ClosingCard } from "./ClosingCard";
import { GoBack } from "./GoBack";
import { slashGroups, type SlashEntry, type SlashGroup } from "./slash-rows";
import { COMMAND_TITLES, COMMAND_WORDS } from "./slash-words";
import { useSlashMenu } from "./SlashMenu";
import { Waiting } from "./Waiting";
import { hintOf, writtenMod } from "./hints";
import { PlanNote as PlanNoteLine } from "./PlanNote";
import { Talk } from "./Talk";
import { PluginMark } from "./PluginMark";
import { useOwn } from "./own";
import { S } from "./strings";
import type { ComposerActionId, ComposerContext, ComposerProps } from "./types";

/** At most this many attachments ride one message (the daemon refuses more). */
export const MAX_ATTACHMENTS = 20;
/** The field grows with its text up to this height, then scrolls. */
export const MAX_FIELD_HEIGHT = 240;
/** A field taller than this holds more than one line. */
const ONE_LINE = 36;

function hasFiles(e: DragEvent): boolean {
  return [...(e.dataTransfer?.types ?? [])].includes("Files");
}

/** An image the host resolved (`blob:`, inline data, the app's asset scheme); never a web URL. */
function safeAsset(url: string | undefined): string | undefined {
  return url && /^(blob:|data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]|moss-asset:)/i.test(url) ? url : undefined;
}

/** How the footer gives way where its words don't fit, a step at a time (`data-drop`): no effort word, the folder, environment and
 *  branch as icons, then the cross of a level of its own, then the level, then the model as one. The model and the level always go by their short names. No name is cut before the last step. */
export const FOOTER_DROPS = 5;

/** The folders a list draws at once: the field finds the others. */
const SHOWN_FOLDERS = 30;

/** The branches the menu draws at once: the field finds the others. */
const SHOWN_BRANCHES = 30;

/** A menu's sections as the slash menu's groups: a row with a menu of its own stands as that menu's rows, under its name. */
function groupsOf(sections: readonly MenuSection[]): SlashGroup[] {
  return sections.flatMap((sec) => {
    const plain = sec.items.filter((i) => i.submenu === undefined);
    return [
      ...(plain.length > 0 ? [{ ...(sec.title !== undefined ? { title: sec.title } : {}), rows: plain.map((i) => ({ key: i.id, label: i.label, ...(i.detail ? { about: i.detail } : {}), ...(i.tag ? { whose: i.tag } : {}), ...(i.checked ? { checked: true } : {}), ...(i.off ? { off: true } : {}), ...(i.onPick ? { pick: i.onPick } : {}) })) }] : []),
      ...sec.items.flatMap((i) => (i.submenu === undefined ? [] : [{ title: i.submenu.label, rows: groupsOf(i.submenu.sections).flatMap((g) => g.rows) }])),
    ];
  });
}

/** The effort levels, as the model menu lists them. */
function effortMenu(model: NonNullable<ComposerProps["model"]>) {
  const effort = modelSections({ ...model, models: [], find: "", onFind: () => {}, all: false, onAll: () => {} }).flatMap((x) => x.items).find((i) => i.id === "effort");
  return effort?.submenu;
}

function effortGroups(model: NonNullable<ComposerProps["model"]>): SlashGroup[] {
  return groupsOf(effortMenu(model)?.sections ?? []);
}

export function Composer(props: ComposerProps) {
  const {
    botName,
    value,
    onChange,
    onSend,
    next,
    notice,
    attachments = [],
    onAttach,
    onRemoveAttachment,
    onAddFiles,
    takesFiles = false,
    sending = false,
    running = false,
    whileRunning = "interrupts",
    waiting = [],
    waitingOf,
    planNote,
    closing,
    onStop,
    task,
    asleep,
    model,
    many,
    options = [],
    level,
    attached,
    maxAttachments = MAX_ATTACHMENTS,
    placeholder,
    hint,
    mac,
    autoFocus,
    typesOn,
    of = "",
    fieldRef,
    renderAction,
    added,
    mic,
    wave,
    talk,
    slash,
    initialMenu,
    openLevel,
    controlsInside = false,
    place,
    context,
    contextLater = false,
    rowLater = false,
    onContextOpen,
    branches,
    folder,
    environments,
    plugins,
    onAddFolder,
    onChangeFolder,
  } = props;
  const ownField = useRef<HTMLTextAreaElement>(null);
  const field = fieldRef ?? ownField;
  const modelPill = useRef<HTMLButtonElement>(null);
  const levelPill = useRef<HTMLButtonElement>(null);
  const attachedPill = useRef<HTMLButtonElement>(null);
  const environmentPill = useRef<HTMLButtonElement>(null);
  const noteId = useId();
  const hintId = useId();
  const [dragging, setDragging] = useState(false);
  // The model menu shows the signed-in providers' models; the rest of the catalog (a thousand more) is one press away.
  const [allModels, setAllModels] = useOwn(of, false);
  const [find, setFind] = useOwn(of, "");
  const optionPills = useRef(new Map<string, HTMLButtonElement | null>());
  const [menu, setMenu] = useOwn<"add" | "model" | "effort" | "level" | "attached" | "folder" | "environment" | "branch" | "context" | `option:${string}` | null>(of, null, { first: () =>
    initialMenu === "model" && model ? "model" : initialMenu === "level" && level ? "level" : initialMenu === "environment" && environments ? "environment" : null,
  });
  const closeMenu = useCallback(() => { setMenu(null); setFind(""); }, [setFind, setMenu]);
  const addButton = useRef<HTMLButtonElement>(null);
  const folderPill = useRef<HTMLButtonElement>(null);
  const branchPill = useRef<HTMLButtonElement>(null);
  const contextPill = useRef<HTMLButtonElement>(null);
  const [known, setKnown] = useState<{ name: string; remote?: boolean; elsewhere?: boolean }[]>([]);
  const tooMany = attachments.length > maxAttachments;
  const sendable = !sending && canSend(value, attachments.length, maxAttachments, asleep !== undefined);
  const empty = value.trim().length === 0 && attachments.length === 0;
  const [slashDismissed, setSlashDismissed] = useOwn(of, false);
  useEffect(() => {
    if (!props.openSetting) return;
    setSlashDismissed(slashLine(value) !== undefined);
    setFind("");
    setMenu(props.openSetting.menu);
  }, [props.openSetting, setMenu, setFind, setSlashDismissed]);
  const line = slash ? slashLine(value, slash.entries) : undefined;
  const slashOpen = slash !== undefined && line !== undefined && !slashDismissed;
  // A line that is no longer a command line forgets an Esc.
  useEffect(() => {
    if (line === undefined) setSlashDismissed(false);
  }, [line === undefined]);
  const levelAsked = useRef<number | undefined>(undefined);
  const levelReady = level?.onRequest !== undefined;
  useEffect(() => {
    if (openLevel === undefined || !levelReady || levelAsked.current === openLevel) return;
    levelAsked.current = openLevel;
    setMenu("level");
  }, [openLevel, levelReady]);
  // Each time the list opens it is read again, and the other menus close.
  const onSlashOpen = slash?.onOpen;
  useEffect(() => {
    if (!slashOpen) return;
    setMenu(null);
    onSlashOpen?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashOpen]);

  // Two rows once the words need them, or pictures ride along; one again only when the box is empty, so it doesn't jump while one types.
  const [long, setLong] = useOwn(of, false);
  const tall = !controlsInside && (long || attachments.length > 0);
  // Grow with the text, up to a bound.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    // Typing more at the end rarely changes the height: then one read decides, with no write and no relayout of the sheet.
    // A shorter text, or one that no longer fits, is measured from "auto" as before.
    const grew = measured.current.of === of && value.length > measured.current.value.length;
    measured.current = { of, value };
    if (value === "") setLong(false);
    else if (value.includes("\n")) setLong(true);
    if (grew && el.style.height !== "" && el.scrollHeight <= el.clientHeight) return;
    el.style.height = "auto";
    if (value !== "" && el.scrollHeight > ONE_LINE) setLong(true);
    el.style.height = `${Math.min(el.scrollHeight, MAX_FIELD_HEIGHT)}px`;
  }, [value, tall, of]); // eslint-disable-line react-hooks/exhaustive-deps
  const measured = useRef({ of, value: "" });

  const send = (wait = false) => {
    // A command line is its command's, never a message: Send runs the one picked, as Enter does.
    if (slash && line !== undefined && !slashDismissed) {
      slashMenu.pick();
      return;
    }
    if (!sendable) return;
    if (wait) onSend({ text: value, attachments }, { wait: true });
    else onSend({ text: value, attachments });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (onAttach && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "u" && !e.repeat) {
      e.preventDefault();
      onAttach();
      return;
    }
    // The slash menu takes the keys while a command line is typed and not set aside with Esc (never mid-composition).
    if (slash && line !== undefined && !slashDismissed && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      if (slashMenu.keys(e)) return;
    }
    const action = keyAction(
      {
        key: e.key,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        isComposing: e.nativeEvent.isComposing,
        keyCode: e.keyCode,
      },
      running,
    );
    if (action === "send" || action === "wait") {
      e.preventDefault();
      // A held Enter repeats; only the first press sends.
      if (!e.repeat) send(action === "wait" && whileRunning !== "interrupts");
    } else if (action === "stop" && onStop) {
      e.preventDefault();
      onStop();
    }
  };

  const action = (id: ComposerActionId, standard: ReactNode): ReactNode => (renderAction ? renderAction(id, standard) : standard);

  // The + takes pictures, and any file in a coding session. Where plugins have commands it opens a small menu of both; else it goes straight to the pictures.
  const withMenu = slash !== undefined;
  const attach = onAttach
    ? action(
        "attach",
        <button
          key="attach" ref={addButton} type="button" className="cl-composer__icon-button" aria-label={withMenu ? S.add : S.attach} title={withMenu ? S.add : S.attach}
          {...(withMenu ? { "aria-haspopup": "menu" as const, "aria-expanded": menu === "add" } : {})}
          onClick={() => (withMenu ? setMenu((m) => (m === "add" ? null : "add")) : onAttach())}
        >
          <IconPlus />
        </button>,
      )
    : null;

  // The footer is one line. When its words do not fit, whole parts give way before anything is cut: the effort word first, then the
  // computer's name (both stay in the pills' tooltips); only then do the mode and the model fade (docs/brand.md, the fade).
  const footerRow = useRef<HTMLDivElement | null>(null);
  const footerKey = [model?.model, model?.effort, model?.models.map((m) => m.label).join(","), level?.level, level?.computer, level?.levels.map((l) => l.label).join(","), attached?.name, attached?.computers.map((c) => c.name).join(","), place?.folder?.name, place?.computer?.name, options.map((o) => `${o.id}=${o.value}`).join(",")].join("|");
  useLayoutEffect(() => {
    const row = footerRow.current;
    if (!row) return;
    const fit = () => {
      const labels = [...row.querySelectorAll<HTMLElement>(".cl-composer__pill-label, .cl-composer__pill-detail")];
      const clipped = (el: HTMLElement) => el.getClientRects().length > 0 && el.scrollWidth > el.clientWidth + 1;
      let drop = 0;
      row.dataset.drop = "0";
      while (drop < FOOTER_DROPS && labels.some(clipped)) row.dataset.drop = String(++drop);
      // Measure again after all whole-word drops. The remaining label needs its fade even when animations are off.
      for (const label of labels) label.toggleAttribute("data-overflowing", clipped(label));
    };
    fit();
    // Again whenever a face finishes loading (a word's width changes with it, the row's does not), and whenever the row or one of its
    // pills changes size (a pill grows with its words until the row is full).
    let live = true;
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    const onFonts = () => { if (live) fit(); };
    void fonts?.ready.then(onFonts);
    fonts?.addEventListener?.("loadingdone", onFonts);
    const watch = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    if (watch) for (const el of [row, ...row.children]) watch.observe(el);
    return () => { live = false; fonts?.removeEventListener?.("loadingdone", onFonts); watch?.disconnect(); };
  }, [footerKey, controlsInside]);

  /** `Claude Opus 5.5` is `Opus 5.5` in the row: the maker's name is in the menu and the tooltip. */
  const shortModel = (name: string) => name.replace(/^Claude (?=\S)/, "");
  const modelLabel = model ? (model.models.find((m) => m.id === model.model)?.label ?? modelName(model.model)) || S.defaultModel : "";
  const effortShown = model?.effort ?? model?.defaultEffort;
  const beside = [effortShown === undefined ? "" : effortName(effortShown), many?.on === true ? S.many : ""].filter((x) => x !== "").join(" · ");
  const modelButton = model
    ? action(
        "model",
        <button
          key="model"
          ref={modelPill}
          type="button"
          className="cl-composer__pill"
          aria-haspopup="menu"
          aria-expanded={menu === "model"}
          aria-label={S.model([modelLabel, effortShown, many?.on === true ? S.many : undefined].filter((x) => x !== undefined && x !== "").join(", "))}
          onClick={() => setMenu((m) => (m === "model" ? null : "model"))}
        >
          <span className="cl-composer__pill-icon"><IconModel /></span>
          <span className="cl-composer__pill-label" data-model="" title={beside !== "" ? `${modelLabel}, ${beside}` : modelLabel}>{shortModel(modelLabel)}</span>
          {beside !== "" && <span className="cl-composer__pill-detail" data-drop-order="1">{beside}</span>}
        </button>,
      )
    : null;

  // One pill for each option the agent lets the person choose (a fixed list of values), after the model's.
  const optionButtons = options.map((o) => {
    const label = o.values.find((v) => v.value === o.value)?.label ?? o.value ?? "";
    return (
      <button
        key={`option:${o.id}`}
        ref={(el) => { optionPills.current.set(o.id, el); }}
        type="button"
        className="cl-composer__pill"
        data-option={o.id}
        aria-haspopup="menu"
        aria-expanded={menu === `option:${o.id}`}
        aria-label={S.option(o.name, label)}
        disabled={o.later === true}
        data-later={o.later}
        onClick={() => setMenu((m) => (m === `option:${o.id}` ? null : `option:${o.id}`))}
      >
        <span className="cl-composer__pill-label">{o.name}</span>
        {label !== "" && <span className="cl-composer__pill-detail">{label}</span>}
      </button>
    );
  });
  const openOption = options.find((o) => menu === `option:${o.id}`);

  // The environment the session is attached to, when it isn't this computer: its name with its kind's icon. A press
  // lists the environments, read-only (the agent attaches; the person watches).
  const kindIcon = (c: { kind?: string; hasDisplay?: boolean }): ReactNode =>
    c.kind === "cloud" ? <IconCloud /> : c.kind === "phone" ? <IconPhone /> : c.hasDisplay === false ? <IconServer /> : <IconMonitor />;
  const attachedButton = attached
    ? (
        <button
          key="attached"
          ref={attachedPill}
          type="button"
          className="cl-composer__pill"
          data-attached={attached.name}
          aria-haspopup="menu"
          aria-expanded={menu === "attached"}
          aria-label={S.attached(attached.name)}
          title={S.attached(attached.name)}
          onClick={() => setMenu((m) => (m === "attached" ? null : "attached"))}
        >
          {kindIcon(attached)}
          <span className="cl-composer__pill-label" title={attached.name}>{attached.name}</span>
        </button>
      )
    : null;

  const levelName = (id: string) => level?.levels.find((l) => l.id === id)?.label ?? level?.words?.[id]?.label ?? id;
  const levelLabel = level ? levelName(level.level) : "";
  const levelWords = level && (
    <>
      {place === undefined ? <IconShield /> : <span className="cl-composer__pill-icon"><IconShield /></span>}
      {/* One or two words, as in the owner's reference; the whole name is in the tooltip, the menu and the button's own label. */}
      <span className="cl-composer__pill-label" data-short="" title={`${levelLabel}, ${level.computer}`}>{(level.words ?? LEVEL_WORDS)[level.level]?.short ?? levelLabel}</span>
      {place === undefined && <span className="cl-composer__pill-detail" data-drop-order="2" title={level.computer}>{level.computer}</span>}
    </>
  );
  // The session has a level of its own that isn't the one it would follow: the words stand in a box, and its cross takes the level back.
  const ownLevel = level?.onRequest !== undefined && level.follows !== undefined && level.follows !== level.level;
  const levelButton = level === undefined ? null : level.onRequest === undefined
    ? action("level", <span key="level" className="cl-composer__pill cl-composer__pill--static" data-level={level.level} aria-label={S.level(level.computer, levelLabel)}>{levelWords}</span>)
    : action(
        "level",
        <span key="level" className="cl-composer__level" data-own={ownLevel || undefined}>
          <button ref={levelPill} type="button" className="cl-composer__pill" data-level={level.level} aria-haspopup="menu" aria-expanded={menu === "level"}
            aria-label={S.sessionLevel(levelLabel)} onClick={() => setMenu((m) => (m === "level" ? null : "level"))}>
            {levelWords}
          </button>
          {ownLevel && (
            <button type="button" className="cl-composer__follow" aria-label={S.levelFollow(level.computer)} title={`${S.levelFollow(level.computer)}: ${levelName(level.follows!)}`} onClick={() => level.onRequest!(null)}>
              <IconBack />
            </button>
          )}
        </span>,
      );


  // Where the session works: its folder and the environment it runs on. Words to read, not controls. The environment it is attached to
  // stands in place of the second.
  const placeItems = place && (
    <>
      {place.folder && (folder === undefined ? (
        <span className="cl-composer__pill cl-composer__pill--static" data-place="folder" title={place.folder.path} aria-label={S.folder(place.folder.name)}>
          <IconFolder />
          <span className="cl-composer__pill-label" data-drop-order="2">{place.folder.name}</span>
        </span>
      ) : (
        <button ref={folderPill} type="button" className="cl-composer__pill" data-place="folder" title={place.folder.path} aria-label={S.folder(place.folder.name)} aria-haspopup="menu" aria-expanded={menu === "folder"}
          onClick={() => setMenu((m) => (m === "folder" ? null : "folder"))}>
          <IconFolder />
          <span className="cl-composer__pill-label" data-drop-order="2">{place.folder.name}</span>
        </button>
      ))}
      {place.computer && !attached && (environments !== undefined ? (
        <button ref={environmentPill} type="button" className="cl-composer__pill" data-place="environment" title={place.computer.name} aria-label={S.environment(place.computer.name)} aria-haspopup="menu" aria-expanded={menu === "environment"}
          onClick={() => setMenu((m) => (m === "environment" ? null : "environment"))}>
          {kindIcon(place.computer)}
          <span className="cl-composer__pill-label" data-drop-order="2">{place.computer.name}</span>
        </button>
      ) : (
        <span className="cl-composer__pill cl-composer__pill--static" data-place="environment" title={place.computer.name} aria-label={S.environment(place.computer.name)}>
          {kindIcon(place.computer)}
          <span className="cl-composer__pill-label" data-drop-order="2">{place.computer.name}</span>
        </span>
      ))}
      {(place.branch !== undefined || branches !== undefined) && (
        branches === undefined ? (place.branch !== undefined &&
          <span className="cl-composer__pill cl-composer__pill--static" data-place="branch" title={place.branch} aria-label={S.branch(place.branch)}>
            <IconBranch />
            <span className="cl-composer__pill-label" data-drop-order="2">{place.branch}</span>
          </span>
        ) : (
          <button ref={branchPill} type="button" className="cl-composer__pill" data-place="branch" title={place.branch ?? S.noBranch} aria-label={place.branch === undefined ? S.noBranch : S.branch(place.branch)} aria-haspopup="menu" aria-expanded={menu === "branch"}
            onClick={() => {
              if (menu === "branch") return closeMenu();
              branches.read().then(setKnown, () => setKnown([]));
              setMenu("branch");
            }}>
            <IconBranch />
            <span className="cl-composer__pill-label" data-drop-order="2">{place.branch ?? S.noBranch}</span>
          </button>
        )
      )}
    </>
  );

  // Mid-turn with nothing typed, Stop takes Send's place; with a draft, Send takes Stop's in a coding session (Esc still stops), and beside a
  // bot, where a message interrupts, both stand. Stop is a square, Send an arrow on the accent: never alike.
  const stopShows = running && onStop !== undefined && task !== true && (empty || whileRunning === "interrupts");
  // The microphone stands beside them, whatever is in the box. Send comes with the first word or picture: at rest there is nothing to send
  // and no button for it (a plugin's own in its place says itself when it shows).
  // While a talk is open its line has the microphone, and the box's own gives way.
  const talks = talk !== undefined && talk.phase !== "over";
  const micShown = !(wave === undefined && (mic === undefined || talks));
  // Stop stands after the microphone, so an answer's end would move the microphone from under the pointer, and a press on its way would miss it: while the
  // pointer is over it, or it is pressed (a key or a finger too), Stop's room stays, empty, until it is left.
  const [micOver, setMicOver] = useState(false);
  const [micPressed, setMicPressed] = useState(false);
  const micTouched = micShown && (micOver || micPressed);
  const stopStood = useRef(false);
  if (!micTouched) stopStood.current = false;
  else if (running) stopStood.current = stopShows;
  const stopRoom = !running && micTouched && stopStood.current;
  useEffect(() => { if (!micShown) { setMicOver(false); setMicPressed(false); } }, [micShown]);
  // The release is heard on the window: a press dragged away from the button ends there.
  useEffect(() => {
    if (!micPressed) return;
    const end = (): void => setMicPressed(false);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => { window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); };
  }, [micPressed]);
  const stopButton = stopShows || stopRoom
    ? action(
        "stop",
        <button key="stop" type="button" className={stopRoom ? "cl-composer__stop-room" : "cl-composer__stop"} style={stopRoom ? { visibility: "hidden" } : undefined} aria-label={S.stop} title={S.stop} onClick={onStop}>
          <IconStop />
        </button>,
      )
    : null;
  const micPlace = !micShown ? null
    : <span key="mic" className="cl-composer__mic" onPointerEnter={() => setMicOver(true)} onPointerLeave={() => setMicOver(false)} onPointerDown={() => setMicPressed(true)}
        onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") setMicPressed(true); }} onKeyUp={() => setMicPressed(false)} onBlur={() => setMicPressed(false)}>
        {wave !== undefined && <span className="cl-composer__wave" data-alone={talks || mic === undefined || undefined}>{wave}</span>}{!talks && mic}</span>;
  const sendButton = action(
    "send",
    empty && task !== true ? null : (
      <button key="send" type="button" className="cl-composer__send" data-rest={empty || undefined} aria-label={S.send} title={S.send} disabled={!sendable} aria-busy={sending || undefined} onClick={(e) => { send(); if ((e.nativeEvent as PointerEvent).pointerType !== "touch") field.current?.focus({ preventScroll: true }); }}>
        <IconArrowUp />
      </button>
    ),
  );

  const note = asleep ? (
    <div className="cl-composer__note" data-kind="asleep" id={noteId} role="status">
      <IconMoon />
      {S.asleep(botName, asleep.reason)}
    </div>
  ) : running && !empty && whileRunning === "interrupts" ? (
    <div className="cl-composer__note" data-kind={whileRunning} id={noteId}>{S.interruptHint(botName)}</div>
  ) : null;
  // A coding session's grey words are its hint, drawn over the empty box so that its keys can be signs.
  const hinted = hint !== undefined && value === "" ? hintOf(hint, mac) : undefined;

  // The branches the menu lists: every other one, by what the field says; a name none of them has can be made from here.
  const word = find.trim();
  const matchingBranches = known.filter((b) => b.name !== place?.branch && b.name.toLowerCase().includes(word.toLowerCase()));
  const found = matchingBranches.slice(0, SHOWN_BRANCHES);
  const fresh = word !== "" && !/\s/.test(word) && !known.some((b) => b.name === word);
  const levelRows: MenuItem[] = level === undefined ? [] : level.levels.map((l) => ({
    id: l.id,
    label: l.label,
    detail: l.detail,
    checked: l.id === level.level,
    onPick: () => {
      if (l.id !== level.level) level.onRequest?.(l.id);
    },
  }));
  // The way back in the menu too: the cross goes where there is no room for it.
  const levelSections = [{ items: levelRows }, ...(ownLevel ? [{ items: [{ id: "follow", label: S.levelFollow(level!.computer), value: LEVEL_WORDS[level!.follows!]?.short ?? levelName(level!.follows!), action: true, onPick: () => level!.onRequest!(null) }] }] : [])];
  const adding = slash?.folders;
  const effort = menu === "effort" && model ? effortMenu(model) : undefined;
  const openers = { add: addButton, model: modelPill, effort: modelPill, level: levelPill, attached: attachedPill, folder: folderPill, environment: environmentPill, branch: branchPill, context: contextPill };
  const menuSide = adding || menu === "add" || menu === "attached" || menu === "folder" || menu === "environment" || menu === "branch" || (menu === "level" && controlsInside) ? "start" : "end";
  const matchingFolders = (adding?.inside ?? []).filter((f) => f.name.toLowerCase().includes(adding!.word.trim().toLowerCase()));
  const inFolder = matchingFolders.slice(0, SHOWN_FOLDERS);
  const folderNote = adding?.more ? S.foldersLimited : matchingFolders.length > SHOWN_FOLDERS ? S.filterMore : undefined;
  const openMenu =
    adding ? (
      <ChoiceMenu label={S.foldersOn(adding.environment)} {...(folderNote && { note: folderNote })} side="start" opener={folderPill} onClose={adding.onClose} find={{ label: S.filterFolders, value: adding.word, onChange: adding.onWord }} sections={[
        { items: [
          ...(adding.name !== undefined && adding.onAdd ? [{ id: "add", label: adding.change ? S.goOnIn(adding.name) : S.addThis(adding.name), icon: adding.change ? <IconFolder /> : <IconPlusRow />, action: true, onPick: adding.onAdd }] : []),
          ...(adding.onUp ? [{ id: "up", label: S.upOne, icon: <IconArrowUp />, action: true, stays: true, onPick: adding.onUp }] : []),
        ] },
        ...(adding.word === "" ? [{ title: S.recentFolders, items: adding.recent.map((f, i) => ({ id: `r${i}`, label: f.name, icon: <IconFolder />, action: true, ...(f.branch !== undefined ? { value: f.branch } : {}), onPick: f.onAdd })) }] : []),
        { ...(adding.name === undefined ? { title: adding.environment } : {}), items: inFolder.length > 0 ? inFolder.map((f, i) => ({ id: `f${i}:${f.name}`, label: f.name, icon: <IconFolder />, action: true, stays: true, onPick: f.onOpen }))
          : [{ id: "none", label: adding.inside === undefined ? S.lookingThere : S.noFolders, action: true, off: true, stays: true }] },
      ].filter((x) => x.items.length > 0)} />
    ) : menu === "add" && onAttach ? (
      <ChoiceMenu
        label={S.add}
        side="start"
        opener={addButton}
        onClose={closeMenu}
        sections={[{
          items: [
            { id: "pictures", label: takesFiles ? S.addFiles : S.addPictures, icon: takesFiles ? <IconAttach /> : <IconImage />, shortcut: writtenMod("U", mac), action: true, onPick: onAttach },
            ...(onAddFolder ? [{ id: "folder", label: S.addFolderRow, icon: <IconFolder />, action: true, onPick: onAddFolder }] : []),
            { id: "commands", label: S.slashMenu, icon: <IconSlash />, action: true, onPick: () => { onChange(value.trim() === "" ? "/" : value.startsWith("/") ? value : `/${value}`); requestAnimationFrame(() => field.current?.focus()); } },
            ...(plugins ? [{ id: "plugins", label: S.plugins, icon: <IconPlugins />, submenu: {
              label: S.plugins,
              ...(plugins.list.length > 0 ? { find: { label: S.findPlugins, value: find, onChange: setFind } } : {}),
              sections: [{ items: ((shown) => (shown.length > 0 ? shown : [{ id: "none", label: plugins.list.length === 0 ? S.noPlugins : S.nothingFound, action: true, off: true, stays: true }]))(plugins.list.filter((p) => p.name.toLowerCase().includes(find.trim().toLowerCase())).map((p): MenuItem => ({
                id: `p:${p.id}`, label: p.name, icon: <PluginMark id={p.id} name={p.name} />,
                // One that waits for its sign-in does nothing yet: a press goes to its page.
                ...(p.needSignIn || plugins.onSwitch === undefined ? { action: true, ...(p.needSignIn ? { tag: S.signIn, tagWaits: true } : {}), onPick: () => plugins.onOpen(p.id) } : { on: !p.off, onPick: () => plugins.onSwitch!(p.id, p.off === true) }),
              }))) }],
              foot: [{ id: "manage", label: S.managePlugins, icon: <IconPlugins />, action: true, leads: true, onPick: () => plugins.onOpen() }],
            } }] : []),
            ...(level?.onRequest !== undefined ? [{ id: "level", label: S.levelRow, icon: <IconShield />, value: LEVEL_WORDS[level.level]?.short ?? levelLabel, submenu: { label: S.levelMenu, sections: levelSections } }] : []),
          ],
        }]}
      />
    ) : effort ? (
      <ChoiceMenu label={effort.label} side="end" opener={modelPill} onClose={closeMenu} sections={effort.sections} />
    ) : menu === "model" && model ? (
      <ChoiceMenu
        label={S.modelMenu}
        side="end"
        keys
        opener={modelPill}
        onClose={closeMenu}
        sections={[...modelSections({ ...model, find, onFind: setFind, all: allModels, onAll: () => setAllModels(true) }), ...(many === undefined ? [] : [{ items: [
          { id: "many", label: S.many, detail: S.manyLine(many), on: many.on, stays: true, onPick: () => many.onSwitch(!many.on) },
        ] }])]}
      />
    ) : openOption ? (
      <ChoiceMenu
        label={S.optionMenu(openOption.name)}
        side="end"
        opener={{ current: optionPills.current.get(openOption.id) ?? null }}
        onClose={closeMenu}
        sections={[{
          title: openOption.name,
          items: openOption.values.map((v) => ({ id: v.value, label: v.label, checked: v.value === openOption.value, onPick: () => openOption.onChange(v.value) })),
        }]}
      />
    ) : menu === "attached" && attached ? (
      <ChoiceMenu
        label={S.attachedMenu}
        side="start"
        opener={attachedPill}
        onClose={closeMenu}
        note={S.attachedNote}
        sections={[
          {
            title: S.attachedMenu,
            items: attached.computers.map((c) => ({
              id: c.name,
              label: c.name,
              detail: c.here === true ? S.attachedHere : c.state !== undefined && c.state !== "online" ? S.attachedAway : undefined,
              checked: c.attached === true,
              action: true,
              stays: true,
            })),
          },
        ]}
      />
    ) : menu === "environment" && environments && place?.computer ? (
      <ChoiceMenu label={S.environment(place.computer.name)} side="start" opener={environmentPill} onClose={closeMenu} sections={[
        { items: [{ id: "here", label: place.computer.name, detail: S.environmentHere, icon: kindIcon(place.computer), checked: true, action: true, stays: true }] },
        ...(environments.onContinue === undefined ? [] : [{ items: environments.others.map((e) => ({ id: e.name, label: S.continueOn(e.name), icon: kindIcon(e), action: true, ...(e.off === undefined ? { onPick: () => environments.onContinue!(e.name) } : { off: true, detail: e.off }) })) }]),
        ...(environments.onNew === undefined ? [] : [{ items: [
          { id: "new", label: S.newSession, icon: <IconPlusRow />, action: true, onPick: () => environments.onNew!() },
          ...(environments.others.length === 0 ? [] : [{ id: "new-on", label: S.newSessionOn, icon: <IconMonitor />, submenu: { label: S.newSessionOn, sections: [{ items: environments.others.map((e) => ({ id: `new:${e.name}`, label: e.name, icon: kindIcon(e), action: true, ...(e.off === undefined ? { onPick: () => environments.onNew!(e.name) } : { off: true, detail: e.off }) })) }] } }]),
        ] }]),
      ].filter((x) => x.items.length > 0)} />
    ) : menu === "folder" && folder && place?.folder ? (
      <ChoiceMenu label={S.folder(place.folder.name)} side="start" opener={folderPill} onClose={closeMenu} sections={[
        { items: [
          ...(folder.onShow ? [{ id: "show", label: S.showFolder, action: true, onPick: folder.onShow }] : []),
          ...(folder.repository ? [{ id: "repository", label: S.openRepository, action: true, onPick: folder.repository.onOpen }] : []),
        ] },
        { items: [
          ...(folder.onCopyPath ? [{ id: "copy", label: S.copyPath, action: true, onPick: folder.onCopyPath }] : []),
          ...(onChangeFolder ? [{ id: "change", label: S.changeFolder, action: true, onPick: onChangeFolder }] : []),
          ...(onAddFolder ? [{ id: "add", label: S.addFolderRow, action: true, onPick: onAddFolder }] : []),
        ] },
        { items: folder.onTerminal ? [{ id: "terminal", label: S.openTerminal, action: true, onPick: folder.onTerminal }] : [] },
      ].filter((s) => s.items.length > 0)} />
    ) : menu === "branch" && branches && place ? (
      <ChoiceMenu label={place.branch === undefined ? S.noBranch : S.branch(place.branch)} side="start" opener={branchPill} onClose={closeMenu} sections={[{ items: [
        { id: "switch", label: S.switchBranch, submenu: {
          label: S.switchBranch, find: { label: S.findBranch, value: find, onChange: setFind },
          ...(matchingBranches.length > SHOWN_BRANCHES && { intro: S.filterMore }),
          sections: [
            { items: found.map((b) => ({ id: `b:${b.name}`, label: b.name, action: true, ...(b.elsewhere ? { off: true, detail: S.branchElsewhere } : b.remote ? { detail: S.branchRemote } : {}), onPick: () => branches.onSwitch(b.name, false) })) },
            ...(fresh ? [{ items: [{ id: "new", label: S.newBranch(word), action: true, onPick: () => branches.onSwitch(word, true) }] }] : found.length === 0 ? [{ items: [{ id: "none", label: S.noBranches, action: true, off: true }] }] : []),
          ],
        } },
        ...(place.branch === undefined ? [] : [{ id: "copy", label: S.copyBranch, action: true as const, onPick: () => branches.onCopy(place.branch!) }]),
      ] }]} />
    ) : menu === "context" && context ? (
      <ContextCard context={context} opener={contextPill} onClose={closeMenu} />
    ) : menu === "level" && level ? (
      <ChoiceMenu
        label={S.levelMenu}
        side={controlsInside ? "start" : "end"}
        opener={levelPill}
        onClose={closeMenu}
        sections={levelSections}
      />
    ) : null;

  useEffect(() => { if (menu === "context") onContextOpen?.(); }, [menu]); // eslint-disable-line react-hooks/exhaustive-deps
  const contextName = (c: ComposerContext): string => (c.tokens === undefined ? S.context : S.contextLabel(percent(c.used)));
  const contextButton = context && (
    <button ref={contextPill} type="button" className="cl-composer__meter" aria-label={contextName(context)} title={contextName(context)} aria-haspopup="dialog" aria-expanded={menu === "context"}
      onClick={() => setMenu((m) => (m === "context" ? null : "context"))}>
      <Meter used={context.used} />
    </button>
  );

  // What the menu lists: the session's settings the box has controls for, then what its host gives, then the plugins' commands.
  const planned = options.find((o) => o.values.some((v) => /^plan$/i.test(v.value)));
  const plans = level?.onRequest !== undefined && level.level !== "plan" && level.levels.some((l) => l.id === "plan") ? level.onRequest : undefined;
  const entries: SlashEntry[] = !slashOpen ? [] : [
    ...(model ? [{ id: "model", name: "model", title: COMMAND_TITLES.model, about: COMMAND_WORDS.model, value: shortModel(modelLabel), setting: true, choices: () => groupsOf(modelSections({ ...model, efforts: [], find: "", onFind: () => {}, all: false, onAll: () => {} })) }] : []),
    ...(level ? [{ id: "permissions", name: "permissions", title: COMMAND_TITLES.permissions, about: COMMAND_WORDS.permissions, value: LEVEL_WORDS[level.level]?.short ?? levelLabel, setting: true, ...(level.onRequest ? { choices: () => groupsOf(levelSections) } : { still: true }) }] : []),
    ...(place?.computer ? [{ id: "environment", name: "environment", title: COMMAND_TITLES.environment, about: COMMAND_WORDS.environment, value: attached?.name ?? place.computer.name, setting: true, still: true }] : []),
    ...(plugins ? [{ id: "plugins", name: "plugins", title: COMMAND_TITLES.plugins, about: COMMAND_WORDS.plugins, setting: true, words: ["plugin"], run: () => plugins.onOpen() }] : []),
    ...(model?.efforts?.length ? [{ id: "effort", name: "effort", about: COMMAND_WORDS.effort, words: ["thinking"], choices: () => effortGroups(model) }] : []),
    ...(plans ? [{ id: "plan", name: "plan", about: COMMAND_WORDS.plan, run: () => plans("plan") }] : planned ? [{ id: "plan", name: "plan", about: COMMAND_WORDS.plan, run: () => planned.onChange(planned.values.find((v) => /^plan$/i.test(v.value))!.value) }] : []),
    ...options.filter((o) => o !== planned).map((o) => ({ id: `option:${o.id}`, name: o.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), about: S.optionMenu(o.name), choices: () => [{ rows: o.values.map((v) => ({ key: v.value, label: v.label, checked: v.value === o.value, pick: () => o.onChange(v.value) })) }] })),
    ...(context ? [{ id: "context", name: "context", about: COMMAND_WORDS.context, words: ["usage", "tokens"], run: () => setMenu("context") }] : []),
    ...(plugins ? [{ id: "mcp", name: "mcp", about: COMMAND_WORDS.mcp, words: ["connectors"], run: () => plugins.onOpen() }] : []),
    ...(slash?.entries ?? []),
  ].map((e: SlashEntry) => ({
    ...e,
    // A command done is off the line, before it acts: what it puts there itself stays. So do the words after one that reads none.
    ...(e.run ? { run: (rest: string) => { onChange(e.takes !== undefined || e.reads || e.skill || e.agent ? "" : rest); e.run!(rest); } } : {}),
    ...(e.choices ? { choices: () => cleared(e.choices!()) } : {}),
  }));
  const cleared = (groups: SlashGroup[]): SlashGroup[] => groups.map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, ...(r.pick ? { pick: () => { onChange(""); r.pick!(); } } : {}) })) }));
  const listed = slashOpen ? slashGroups({
    entries, commands: slash.commands ?? [], recent: slash.recent ?? [], token: line!.token, rest: line!.rest, named: /\s/.test(value), onLine: onChange,
    onCommand: slash.onRun,
  }) : { groups: [] };
  const slashMenu = useSlashMenu({
    line: value, open: slashOpen, field, onLine: onChange, onDismiss: () => setSlashDismissed(true),
    groups: listed.groups, ...(listed.armed !== undefined ? { armed: listed.armed } : {}),
    empty: slash?.commands === undefined ? S.slashLoading : S.slashNone(line?.token ?? ""),
  });

  const slashResult = slash?.result ? (
    <div className="cl-composer__slash-result" role="status" data-refused={slash.result.refused || undefined} aria-label={slash.result.refused ? S.slashRefused(slash.result.name) : S.slashResult(slash.result.name)}>
      <span className="cl-composer__slash-result-name">/{slash.result.name}</span>
      <span className="cl-composer__slash-result-text" dir="auto" data-cut={slash.result.text.length > RESULT_MAX || undefined} title={slash.result.text}>{slash.result.text.slice(0, RESULT_MAX).replace(/[\uD800-\uDBFF]$/, "")}</span>
      <button type="button" className="cl-composer__slash-dismiss" aria-label={S.dismiss} title={S.dismiss} onClick={slash.onDismissResult}>
        <IconCross />
      </button>
    </div>
  ) : null;

  return (
    <div
      className="cl-composer"
      data-running={running || undefined}
      data-asleep={asleep ? true : undefined}
      onDragEnter={(e) => {
        if (onAddFiles && hasFiles(e)) setDragging(true);
      }}
      onDragOver={(e) => {
        if (onAddFiles && hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        const files = [...(e.dataTransfer?.files ?? [])];
        if (onAddFiles && files.length > 0) {
          e.preventDefault();
          onAddFiles(files);
        }
      }}
    >
      {openMenu && <MenuPlace key={adding ? "adding" : menu} opener={() => (adding ? folderPill : openers[menu as keyof typeof openers])?.current ?? (openOption && optionPills.current.get(openOption.id)) ?? null} side={menuSide} {...(menu === "add" && !adding ? { gap: 7 } : menu === "context" ? { gap: 6 } : {})}>{openMenu}</MenuPlace>}
      {slashMenu.node}
      {slash?.goBack && <GoBack {...slash.goBack} keyed={empty} />}
      {slashResult}
      {planNote && <PlanNoteLine {...planNote} />}
      {closing && <ClosingCard {...closing} keyed={empty} />}
      {talk && <Talk {...talk} />}
      <Waiting key={waitingOf} messages={waiting} joins={whileRunning === "joins"} onNone={() => field.current?.focus()} />
      {next && !talks && (
        <div className="cl-composer__next" role="group" aria-label={S.next}>
          {next.messages.map((text) => <button key={text} type="button" className="cl-composer__next-one" title={text} onClick={() => next.onPick(text)}><span className="cl-composer__next-words">{text}</span></button>)}
        </div>
      )}
      <UltraThinMaterial surface="composer" underlay className="cl-composer__box">
        {attachments.length > 0 && (
          <ul className="cl-composer__attachments">
            {attachments.map((a) => (
              <li key={a.id} className="cl-composer__attachment" data-kind={a.place !== undefined ? "part" : a.kind === "image" && safeAsset(a.previewUrl) ? "image" : "file"} title={a.place !== undefined ? `${a.name}, ${a.place}` : a.path ?? a.name}>
                {a.place !== undefined ? <>
                  {safeAsset(a.previewUrl) ? <img className="cl-composer__part" src={safeAsset(a.previewUrl)} alt="" /> : <IconFile />}
                  <span className="cl-composer__part-words"><span className="cl-composer__attachment-name">{a.name}</span><span className="cl-composer__part-place">{a.place}</span></span>
                </> : a.kind === "image" && safeAsset(a.previewUrl) ? <img className="cl-composer__thumb" src={safeAsset(a.previewUrl)} alt={a.name} /> : <><IconFile /><span className="cl-composer__attachment-name">{a.name}</span></>}
                {onRemoveAttachment && (
                  <button type="button" className="cl-composer__remove" aria-label={S.remove(a.name)} onClick={() => onRemoveAttachment(a.id)}>
                    <IconCross />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {notice !== undefined && notice !== "" && (
          <div className="cl-composer__error" role="alert" data-notice="send">
            {notice}
          </div>
        )}
        {tooMany && (
          <div className="cl-composer__error" role="alert">
            {S.tooManyAttachments(maxAttachments)}
          </div>
        )}
        <div className="cl-composer__row" data-tall={tall || undefined}>
          {attach}
          <textarea
            ref={field}
            className="cl-composer__field"
            data-moss-types-on={typesOn}
            rows={1}
            value={value}
            aria-label={S.label(botName)}
            aria-describedby={[note && noteId, hinted && hintId].filter(Boolean).join(" ") || undefined}
            {...slashMenu.aria}
            placeholder={hint !== undefined ? undefined : placeholder ?? S.placeholder(botName)}
            autoFocus={autoFocus}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              const files = [...(e.clipboardData?.files ?? [])];
              if (!onAddFiles || files.length === 0) return;
              // Files go to the host; text pasted with them still lands in the field.
              const data = e.clipboardData;
              const text = typeof data?.getData === "function" ? data.getData("text/plain") : "";
              if (text.length === 0) e.preventDefault();
              onAddFiles(files);
            }}
          />
          {hinted && <span className="cl-composer__hint" data-tall={tall || undefined} aria-hidden="true">{hinted.shows}</span>}
          {hinted && <span id={hintId} hidden>{hinted.says}</span>}
          {slashOpen && value === "/" && <span className="cl-composer__filter" data-tall={tall || undefined} aria-hidden="true">{S.slashFilter}</span>}
          <span className="cl-composer__push" />
          {added}
          {!controlsInside && micPlace}
          {!controlsInside && stopButton}
          {!controlsInside && sendButton}
        </div>
        {controlsInside && (
          // Inside the box (the theme's arrangement): the level and the model at the start, stop or send at the end.
          <div className="cl-composer__under" data-inside="" ref={footerRow}>
            {levelButton}
            {contextButton}
            {attachedButton}
            {modelButton}
            {optionButtons}
            <span className="cl-composer__spacer" />
            {micPlace}
            {stopButton}
            {sendButton}
          </div>
        )}
        {dragging && <div className="cl-composer__drop">{S.dropHere}</div>}
      </UltraThinMaterial>
      {!controlsInside && (rowLater || placeItems || contextButton || levelButton || attachedButton || modelButton || optionButtons.length > 0) && (
        <div className="cl-composer__under" ref={footerRow}>
          {placeItems}
          {attachedButton}
          <span className="cl-composer__spacer" />
          {modelButton}
          {optionButtons}
          {levelButton}
          {contextButton ?? (contextLater && <span className="cl-composer__meter-room" aria-hidden="true" />)}
        </div>
      )}
      {note}
    </div>
  );
}
