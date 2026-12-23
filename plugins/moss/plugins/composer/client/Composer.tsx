// The composer: where the user writes to a bot. Enter sends, Shift+Enter starts a new line, Escape
// stops a running turn. A message sent while the bot is mid-turn interrupts it at once (spec §6.4).
// While no computer running the bot can be reached, the draft stays and sending waits.
//
// `onSend` runs inside the key press or click itself, never after an await or a timer: the app
// counts a send as the user's only while that event's activation is still fresh (spec §5.5).
//
// Layout: one line at rest (+, the text, the microphone, Send or Stop). With pictures, or once the words need a second line, the text
// takes the whole width and the buttons stand under it, until the box is empty again. Beneath the box: where the session works (its
// folder, its environment) at the start, the model and the approval level at the end. A menu opens inside the part, in the flow
// above the box, so it never lies over the conversation where a sealed card's buttons sit (review
// item 1); it also closes when a card arrives.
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
import { UltraThinMaterial } from "@waifucave/moss-plugin-sdk/ui";
import { IconArrowUp, IconChevronDown, IconCloud, IconCross, IconFile, IconFolder, IconImage, IconMonitor, IconMoon, IconPhone, IconPlus, IconServer, IconShield, IconSlash, IconStop } from "./icons";
import { canSend, keyAction } from "./keys";
import { Menu } from "./Menu";
import { armedFor, matchCommands, slashLine, type SlashItem } from "./slash";
import { effortName, EFFORT_WORDS, S } from "./strings";
import type { ComposerActionId, ComposerProps } from "./types";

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

/** The most models the menu itself lists; the others are one row further ("More models"). */
export const MAIN_MODELS = 6;
/** The newest version of each model by its name ("Claude Opus 5.5" over "Claude Opus 5", "GPT-6.2 Sol" over "GPT-6 Sol"), by id. A name with
 *  no number stands for itself; of two with one name the shorter id is the model, the other a dated copy of it. */
export function newestOfEach(models: readonly { id: string; label: string; detail?: string }[]): Set<string> {
  const best = new Map<string, { id: string; version: number[] }>();
  for (const m of models) {
    const at = /^(.*?)[\s-]?(\d+(?:\.\d+)*)(.*)$/.exec(m.label);
    const key = `${m.detail ?? ""}|${at === null ? m.label : `${at[1]}|${at[3]}`}`;
    const version = at === null ? [] : at[2]!.split(".").map(Number);
    const was = best.get(key);
    const newer = was === undefined ? 1 : version.map((v, i) => v - (was.version[i] ?? 0)).find((d) => d !== 0) ?? (version.length - was.version.length || was.id.length - m.id.length);
    if (newer > 0) best.set(key, { id: m.id, version });
  }
  return new Set([...best.values()].map((b) => b.id));
}
/** The most matches the field of "More models" lists at once. */
const FOUND_MODELS = 60;

/** How many parts of the footer give way whole, in order (`data-drop-order`): the effort word, then the computer's name. */
export const FOOTER_DROPS = 2;

export function Composer(props: ComposerProps) {
  const {
    botName,
    value,
    onChange,
    onSend,
    notice,
    attachments = [],
    onAttach,
    onRemoveAttachment,
    onAddFiles,
    running = false,
    onStop,
    asleep,
    model,
    options = [],
    level,
    attached,
    cardPending = false,
    maxAttachments = MAX_ATTACHMENTS,
    placeholder,
    autoFocus,
    renderAction,
    added,
    mic,
    slash,
    initialMenu,
    controlsInside = false,
    place,
  } = props;
  const field = useRef<HTMLTextAreaElement>(null);
  const modelPill = useRef<HTMLButtonElement>(null);
  const levelPill = useRef<HTMLButtonElement>(null);
  const attachedPill = useRef<HTMLButtonElement>(null);
  const noteId = useId();
  const [dragging, setDragging] = useState(false);
  // The model menu shows the signed-in providers' models; the rest of the catalog (a thousand more) is one press away.
  const [allModels, setAllModels] = useState(false);
  const [find, setFind] = useState("");
  const optionPills = useRef(new Map<string, HTMLButtonElement | null>());
  const [menu, setMenu] = useState<"add" | "model" | "level" | "attached" | `option:${string}` | null>(() =>
    initialMenu === "model" && model ? "model" : initialMenu === "level" && level ? "level" : null,
  );
  const closeMenu = useCallback(() => { setMenu(null); setFind(""); }, []);
  const addButton = useRef<HTMLButtonElement>(null);
  const tooMany = attachments.length > maxAttachments;
  const sendable = canSend(value, attachments.length, maxAttachments, asleep !== undefined);
  const empty = value.trim().length === 0 && attachments.length === 0;
  const slashId = useId();
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashActive, setSlashActive] = useState(0);
  // The row was picked with the arrows (not just the top of the list): Enter runs it whatever is typed.
  const [slashPicked, setSlashPicked] = useState(false);
  const line = slash ? slashLine(value) : undefined;
  const slashOpen = slash !== undefined && line !== undefined && !slashDismissed && !cardPending;
  const slashItems: SlashItem[] = slashOpen && slash.commands ? matchCommands(slash.commands, line!.token) : [];
  const active = slashItems.length === 0 ? -1 : Math.min(slashActive, slashItems.length - 1);
  const armed = active >= 0 && (slashPicked || armedFor(slashItems, slashItems[active], line?.token ?? ""));
  // A line that is no longer a command line forgets an Esc; a new name starts the list at its top.
  useEffect(() => {
    if (line === undefined) setSlashDismissed(false);
  }, [line === undefined]);
  useEffect(() => {
    setSlashActive(0);
    setSlashPicked(false);
  }, [line?.token]);
  // Each time the list opens it is read again, and the other menus close.
  const onSlashOpen = slash?.onOpen;
  useEffect(() => {
    if (!slashOpen) return;
    setMenu(null);
    onSlashOpen?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashOpen]);
  const runSlash = (item: SlashItem) => {
    if (!slash || !line) return;
    slash.onRun(item.command, line.rest, item.display);
  };

  // A card arriving closes any menu, so nothing of the composer's competes with it.
  useEffect(() => {
    if (cardPending) setMenu(null);
  }, [cardPending]);

  // Two rows once the words need them, or pictures ride along; one again only when the box is empty, so it doesn't jump while one types.
  const [long, setLong] = useState(false);
  const tall = !controlsInside && (long || attachments.length > 0);
  // Grow with the text, up to a bound.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    // Typing more at the end rarely changes the height: then one read decides, with no write and no relayout of the sheet.
    // A shorter text, or one that no longer fits, is measured from "auto" as before.
    const grew = value.length > measured.current.length;
    measured.current = value;
    if (value === "") setLong(false);
    else if (value.includes("\n")) setLong(true);
    if (grew && el.style.height !== "" && el.scrollHeight <= el.clientHeight) return;
    el.style.height = "auto";
    if (value !== "" && el.scrollHeight > ONE_LINE) setLong(true);
    el.style.height = `${Math.min(el.scrollHeight, MAX_FIELD_HEIGHT)}px`;
  }, [value, tall]);
  const measured = useRef("");

  const send = () => {
    // A command line goes to its command's plugin, never to the bot: Send runs the command picked, as Enter does.
    if (slash && line !== undefined && !slashDismissed) {
      if (!cardPending && armed) runSlash(slashItems[active]!);
      return;
    }
    if (!sendable) return;
    onSend({ text: value, attachments });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (onAttach && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "u" && !e.repeat) {
      e.preventDefault();
      onAttach();
      return;
    }
    // The slash menu takes the keys while a command line is typed and not set aside with Esc (never mid-composition).
    if (slash && line !== undefined && !slashDismissed && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setSlashDismissed(true);
        return;
      }
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && slashItems.length > 0) {
        e.preventDefault();
        const n = slashItems.length;
        setSlashActive((active + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
        setSlashPicked(true);
        return;
      }
      if (e.key === "Tab" && !e.shiftKey && active >= 0) {
        e.preventDefault();
        const item = slashItems[active]!;
        onChange(`/${item.display} ${line.rest}`);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
        // Enter on a command line runs the command picked, or nothing: the line never goes to the bot from here.
        e.preventDefault();
        if (!e.repeat && !cardPending && armed) runSlash(slashItems[active]!);
        return;
      }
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
    if (action === "send") {
      e.preventDefault();
      // A held Enter repeats; only the first press sends.
      if (!e.repeat) send();
    } else if (action === "stop" && onStop) {
      e.preventDefault();
      onStop();
    }
  };

  const action = (id: ComposerActionId, standard: ReactNode): ReactNode => (renderAction ? renderAction(id, standard) : standard);

  // The + takes pictures. Where plugins have commands it opens a small menu of both; else it goes straight to the pictures.
  const withMenu = slash !== undefined;
  const attach = onAttach
    ? action(
        "attach",
        <button
          key="attach" ref={addButton} type="button" className="cl-composer__icon-button" aria-label={withMenu ? S.add : S.attach} title={withMenu ? S.add : S.attach}
          {...(withMenu ? { "aria-haspopup": "menu" as const, "aria-expanded": menu === "add", disabled: cardPending } : {})}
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

  const modelLabel = model ? (model.models.find((m) => m.id === model.model)?.label ?? model.model) || S.defaultModel : "";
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
          aria-label={S.model(model.effort ? `${modelLabel}, ${model.effort}` : modelLabel)}
          disabled={cardPending}
          onClick={() => setMenu((m) => (m === "model" ? null : "model"))}
        >
          <span className="cl-composer__pill-label" title={model.effort ? `${modelLabel}, ${effortName(model.effort)}` : modelLabel}>{modelLabel}</span>
          {model.effort && <span className="cl-composer__pill-detail" data-drop-order="1">{effortName(model.effort)}</span>}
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
        disabled={cardPending}
        onClick={() => setMenu((m) => (m === `option:${o.id}` ? null : `option:${o.id}`))}
      >
        <span className="cl-composer__pill-label">{o.name}</span>
        {label !== "" && <span className="cl-composer__pill-detail">{label}</span>}
        <IconChevronDown />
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
          disabled={cardPending}
          onClick={() => setMenu((m) => (m === "attached" ? null : "attached"))}
        >
          {kindIcon(attached)}
          <span className="cl-composer__pill-label" title={attached.name}>{attached.name}</span>
          <IconChevronDown />
        </button>
      )
    : null;

  const levelName = (id: string) => level?.levels.find((l) => l.id === id)?.label ?? id;
  const levelLabel = level ? levelName(level.level) : "";
  const requestedLabel = level?.requested && level.requested !== level.level ? levelName(level.requested) : undefined;
  const levelButton = level && level.onRequest === undefined
    ? action(
        "level",
        <span key="level" className="cl-composer__pill cl-composer__pill--static" data-level={level.level} aria-label={S.level(level.computer, levelLabel, undefined)}>
          {place === undefined && <IconShield />}
          <span className="cl-composer__pill-label" title={`${levelLabel}, ${level.computer}`}>{levelLabel}</span>
          {place === undefined && <span className="cl-composer__pill-detail" data-drop-order="2" title={level.computer}>{level.computer}</span>}
        </span>,
      )
    : level
    ? action(
        "level",
        <button
          key="level"
          ref={levelPill}
          type="button"
          className="cl-composer__pill"
          data-level={level.level}
          data-requested={requestedLabel ? level.requested : undefined}
          aria-haspopup="menu"
          aria-expanded={menu === "level"}
          aria-label={S.level(level.computer, levelLabel, requestedLabel)}
          disabled={cardPending}
          onClick={() => setMenu((m) => (m === "level" ? null : "level"))}
        >
          {place === undefined && <IconShield />}
          <span className="cl-composer__pill-label" title={`${levelLabel}, ${level.computer}`}>{levelLabel}</span>
          {place === undefined && <span className="cl-composer__pill-detail" data-drop-order="2" title={level.computer}>{level.computer}</span>}
          {requestedLabel && <span className="cl-composer__pill-request">{S.levelAsked(requestedLabel)}</span>}
          <IconChevronDown />
        </button>,
      )
    : null;


  // Where the session works: its folder and the environment it runs on. Words to read, not controls. The environment it is attached to
  // stands in place of the second.
  const placeItems = place && (
    <>
      {place.folder && (
        <span className="cl-composer__pill cl-composer__pill--static" data-place="folder" title={place.folder.path} aria-label={S.folder(place.folder.name)}>
          <IconFolder />
          <span className="cl-composer__pill-label" data-drop-order="2">{place.folder.name}</span>
        </span>
      )}
      {place.computer && !attached && (
        <span className="cl-composer__pill cl-composer__pill--static" data-place="environment" title={place.computer.name} aria-label={S.environment(place.computer.name)}>
          {kindIcon(place.computer)}
          <span className="cl-composer__pill-label" data-drop-order="2">{place.computer.name}</span>
        </span>
      )}
    </>
  );

  // Mid-turn with nothing typed, Stop takes Send's place; with a draft, Send (which interrupts) sits
  // beside Stop. Stop is a square on the control colour, Send an arrow on the accent: never alike.
  const stopButton =
    running && onStop
      ? action(
          "stop",
          <button key="stop" type="button" className="cl-composer__stop" aria-label={S.stop} title={S.stop} onClick={onStop}>
            <IconStop />
          </button>,
        )
      : null;
  // The microphone stands beside them, whatever is in the box. Send comes with the first word or picture; without a microphone it is
  // there from the start, off.
  const sendButton =
    empty && (mic !== undefined || (running && stopButton !== null))
      ? null
      : action(
          "send",
          <button key="send" type="button" className="cl-composer__send" aria-label={S.send} title={S.send} disabled={!sendable} onClick={send}>
            <IconArrowUp />
          </button>,
        );

  const note = asleep ? (
    <div className="cl-composer__note" data-kind="asleep" id={noteId} role="status">
      <IconMoon />
      {S.asleep(botName, asleep.reason)}
    </div>
  ) : running && !empty ? (
    <div className="cl-composer__note" data-kind="interrupt" id={noteId}>
      {S.interruptHint(botName)}
    </div>
  ) : null;

  // A model's faster modes are their own models (`variantOf`): the Model section lists each base model once, and the
  // Speed section offers the current base's modes, its standard speed first.
  const baseModels = model ? model.models.filter((m) => m.variantOf === undefined) : [];
  const currentBase = model ? (model.models.find((m) => m.id === model.model)?.variantOf?.model ?? model.model) : "";
  const modes = model ? model.models.filter((m) => m.variantOf?.model === currentBase) : [];
  const known = baseModels.some((m) => m.signedIn === true);
  // Of each model's versions the menu itself lists the newest; the older ones are under "More models". One name twice (a dated id beside
  // its plain one) says its id there.
  const makers = new Set(baseModels.filter((m) => !known || m.signedIn === true).map((m) => m.detail));
  const twice = new Set(baseModels.filter((m, i) => baseModels.some((o, j) => j !== i && o.label === m.label && o.detail === m.detail)).map((m) => m.id));
  const ready = known ? baseModels.filter((m) => m.signedIn === true || m.id === currentBase) : baseModels;
  const newest = newestOfEach(ready);
  // The menu lists the first few, the one in use always among them.
  const first = ready.filter((m) => newest.has(m.id)).slice(0, MAIN_MODELS);
  const inUse = ready.find((m) => m.id === currentBase);
  if (inUse !== undefined && !first.includes(inUse)) first.splice(-1, 1, inUse);
  const modelItem = (m: (typeof baseModels)[number]) => ({
    id: m.id,
    label: m.label,
    ...(twice.has(m.id) && !newest.has(m.id) ? { detail: m.id } : {}),
    // Whose model it is, where the list has more than one maker's.
    ...(m.detail !== undefined && makers.size > 1 ? { tag: m.detail } : {}),
    checked: m.id === currentBase,
    onPick: () => model!.onChange({ model: m.id, effort: model!.effort }),
  });
  const word = find.trim().toLowerCase();
  const rest = word !== ""
    ? baseModels.filter((m) => `${m.label} ${m.detail ?? ""} ${m.id}`.toLowerCase().includes(word)).slice(0, FOUND_MODELS)
    : (allModels ? baseModels : ready).filter((m) => !first.includes(m));
  const hidden = known && !allModels && word === "" ? baseModels.length - ready.length : 0;
  const speedNow = modes.find((m) => m.id === model?.model)?.variantOf?.label ?? S.standardSpeed;
  const effortNow = model?.effort ?? model?.defaultEffort;
  const openMenu =
    menu === "add" && onAttach ? (
      <Menu
        label={S.add}
        side="start"
        opener={addButton}
        onClose={closeMenu}
        sections={[{
          items: [
            { id: "pictures", label: S.addPictures, icon: <IconImage />, action: true, onPick: onAttach },
            { id: "commands", label: S.slashMenu, icon: <IconSlash />, action: true, onPick: () => { onChange(value.trim() === "" ? "/" : value.startsWith("/") ? value : `/${value}`); requestAnimationFrame(() => field.current?.focus()); } },
          ],
        }]}
      />
    ) : menu === "model" && model ? (
      <Menu
        label={S.modelMenu}
        side="end"
        keys
        opener={modelPill}
        onClose={closeMenu}
        sections={[
          { items: first.map(modelItem) },
          ...(model.efforts && model.efforts.length > 0
            ? [{
                items: [{
                  id: "effort",
                  label: S.effort,
                  ...(effortNow !== undefined ? { value: effortName(effortNow) } : {}),
                  submenu: {
                    label: S.effort,
                    intro: S.effortIntro,
                    sections: [{
                      items: model.efforts.map((effort) => ({
                        id: `effort-${effort}`,
                        label: effortName(effort),
                        ...(EFFORT_WORDS[effort] !== undefined ? { detail: EFFORT_WORDS[effort]!.detail } : {}),
                        ...(effort === model.defaultEffort ? { tag: S.effortDefault } : {}),
                        checked: effort === effortNow,
                        onPick: () => model.onChange({ model: model.model, effort }),
                      })),
                    }],
                  },
                }],
              }]
            : []),
          ...(modes.length > 0
            ? [{
                items: [{
                  id: "speed",
                  label: S.speed,
                  value: speedNow,
                  submenu: {
                    label: S.speed,
                    sections: [{
                      items: [
                        { id: `speed-${currentBase}`, label: S.standardSpeed, checked: model.model === currentBase, onPick: () => model.onChange({ model: currentBase, effort: model.effort }) },
                        ...modes.map((m) => ({ id: `speed-${m.id}`, label: m.variantOf!.label, checked: m.id === model.model, onPick: () => model.onChange({ model: m.id, effort: model.effort }) })),
                      ],
                    }],
                  },
                }],
              }]
            : []),
          ...(baseModels.length > first.length
            ? [{
                items: [{
                  id: "more-models",
                  label: S.moreModels,
                  submenu: {
                    label: S.moreModels,
                    find: { value: find, onChange: setFind },
                    sections: [{
                      items: [
                        ...rest.map(modelItem),
                        ...(hidden > 0 ? [{ id: "all-models", label: S.allModels(hidden), action: true, stays: true, onPick: () => setAllModels(true) }] : []),
                      ],
                    }],
                  },
                }],
              }]
            : []),
        ]}
      />
    ) : openOption ? (
      <Menu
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
      <Menu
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
    ) : menu === "level" && level ? (
      <Menu
        label={S.levelMenu(level.computer)}
        side={controlsInside ? "start" : "end"}
        opener={levelPill}
        onClose={closeMenu}
        note={S.levelNote}
        sections={[
          {
            title: S.levelMenu(level.computer),
            items: level.levels.map((l) => ({
              id: l.id,
              label: l.label,
              detail: l.detail,
              ...(l.id === level.requested && l.id !== level.level ? { tag: S.levelAskedTag, tagWaits: true } : {}),
              checked: l.id === level.level,
              // A pick only asks: the level stays until the card is answered.
              onPick: () => {
                if (l.id !== level.level) level.onRequest?.(l.id);
              },
            })),
          },
        ]}
      />
    ) : null;

  const slashList = slashOpen ? (
    <div className="cl-composer__slash" id={`${slashId}-list`} role="listbox" aria-label={S.slashMenu}>
      {slashItems.map((item, i) => (
        <div
          key={item.command.name}
          id={`${slashId}-${i}`}
          role="option"
          aria-selected={i === active}
          data-armed={(i === active && armed) || undefined}
          className="cl-composer__slash-item"
          data-own={item.command.own || undefined}
          // The text box keeps the focus: the click runs the command inside its own gesture.
          onMouseDown={(e) => e.preventDefault()}
          // A hover only highlights: it never arms Enter (an arrow pick does).
          onMouseEnter={() => {
            setSlashActive(i);
            setSlashPicked(false);
          }}
          onClick={() => {
            if (!cardPending) runSlash(item);
          }}
        >
          <span className="cl-composer__slash-name">/{item.display}</span>
          <span className="cl-composer__slash-plugin">
            {item.command.own ? <span className="cl-composer__slash-own">{S.slashOwn}</span> : null}
            {item.command.pluginName}
            {item.display !== item.command.name ? <span className="cl-composer__slash-full">{item.command.name}</span> : null}
          </span>
          {item.command.description !== "" && <span className="cl-composer__slash-description">{item.command.description}</span>}
        </div>
      ))}
      {slashItems.length === 0 && (
        <div className="cl-composer__slash-empty" role="presentation">
          {slash?.commands === undefined ? S.slashLoading : S.slashNone(line?.token ?? "")}
        </div>
      )}
      <p className="cl-composer__slash-note">{S.slashNote}</p>
    </div>
  ) : null;

  const slashResult = slash?.result ? (
    <div className="cl-composer__slash-result" role="status" data-refused={slash.result.refused || undefined} aria-label={slash.result.refused ? S.slashRefused(slash.result.name) : S.slashResult(slash.result.name)}>
      <span className="cl-composer__slash-result-name">/{slash.result.name}</span>
      <span className="cl-composer__slash-result-text">{slash.result.text}</span>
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
      {openMenu}
      {slashList}
      {slashResult}
      <UltraThinMaterial surface="composer" underlay className="cl-composer__box">
        {attachments.length > 0 && (
          <ul className="cl-composer__attachments">
            {attachments.map((a) => (
              <li key={a.id} className="cl-composer__attachment" data-kind={a.kind === "image" && safeAsset(a.previewUrl) ? "image" : "file"} title={a.path ?? a.name}>
                {a.kind === "image" && safeAsset(a.previewUrl) ? <img className="cl-composer__thumb" src={safeAsset(a.previewUrl)} alt={a.name} /> : <><IconFile /><span className="cl-composer__attachment-name">{a.name}</span></>}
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
            rows={1}
            value={value}
            aria-label={S.label(botName)}
            aria-describedby={note ? noteId : undefined}
            {...(slashOpen
              ? {
                  role: "combobox",
                  "aria-expanded": true,
                  "aria-controls": `${slashId}-list`,
                  "aria-autocomplete": "list" as const,
                  ...(active >= 0 ? { "aria-activedescendant": `${slashId}-${active}` } : {}),
                }
              : {})}
            placeholder={placeholder ?? S.placeholder(botName)}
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
          <span className="cl-composer__push" />
          {added}
          {!controlsInside && mic}
          {!controlsInside && stopButton}
          {!controlsInside && sendButton}
        </div>
        {controlsInside && (
          // Inside the box (the theme's arrangement): the level and the model at the start, stop or send at the end.
          <div className="cl-composer__under" data-inside="" ref={footerRow}>
            {levelButton}
            {attachedButton}
            {modelButton}
            {optionButtons}
            <span className="cl-composer__spacer" />
            {mic}
            {stopButton}
            {sendButton}
          </div>
        )}
        {dragging && <div className="cl-composer__drop">{S.dropHere}</div>}
      </UltraThinMaterial>
      {!controlsInside && (placeItems || levelButton || attachedButton || modelButton || optionButtons.length > 0) && (
        <div className="cl-composer__under" ref={footerRow}>
          {placeItems}
          {attachedButton}
          <span className="cl-composer__spacer" />
          {modelButton}
          {optionButtons}
          {levelButton}
        </div>
      )}
      {note}
    </div>
  );
}
