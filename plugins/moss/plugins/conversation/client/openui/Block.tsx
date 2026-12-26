import { windowText } from "../window-text";
// One `openui-lang` block of a reply, drawn live by OpenUI's Renderer with MOSS's library (`library.tsx`).
//
// * While the reply streams, the block draws what has come, as OpenUI's streaming parser allows (`isStreaming`); its
//   fields and buttons wait until the reply is whole (a press mid-turn would be a message into the running turn, and
//   the reply's parts are drawn again when it finishes, which would drop what was typed).
// * A closed block that doesn't parse to a program, or names a component the library hasn't, shows as the plain code
//   block it is (`fallback`): the reply is never broken by it. So does a block whose drawing throws. An open block is
//   judged once it closes or the reply ends.
// * A press acts only on the person's own input (`event.isTrusted`): then OpenUI runs the button's action, and a step
//   that would go to the assistant becomes the person's next message through `onAction`, as plain words (the button's
//   label, or a form's "Label: value" lines). `@OpenUrl` opens only what `links.ts` allows, through `onOpenLink`.
import "./no-devtools";
import { faceAccentPaint } from "@waifucave/moss-plugin-sdk/ui";
import { createParser, Renderer, type ActionEvent } from "@openuidev/react-lang";
import { Component, createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { safeLink } from "../links";
import type { FenceBlock } from "../Markdown";
import { AccentContext, BlockContext, type BlockApi } from "./block-context";
import { FENCE_TAG } from "./catalog";
import { library } from "./library";
import { TurnLiveContext } from "./press";
import { UI } from "./strings";

// Only the coding session entry supplies the richer library. A bot uses the default even
// while streaming, before the finished block can be checked.
export const ReplyLibrary = createContext(library);
const parsers = new WeakMap<typeof library, ReturnType<typeof createParser>>();

/** The most source one block may hold (characters). A longer block shows as its code, and the parser isn't run on it
 *  again at each streamed chunk. */
export const MAX_BLOCK = 64 * 1024;

/** Whether a whole block is a program this library can draw: it has an entry, and names only components it knows. */
export function drawable(code: string, selected = library): boolean {
  try {
    let parser = parsers.get(selected);
    if (!parser) {
      parser = createParser(selected.toJSONSchema(), selected.root);
      parsers.set(selected, parser);
    }
    const result = parser.parse(code);
    if (result.root === null && result.rootExpression === undefined) return false;
    return !result.meta.errors.some((e) => e.code === "unknown-component" || (e.code as string) === "parse-failed");
  } catch {
    return false;
  }
}

/** Shows the plain block when drawing throws; tries again when the block's text changes. */
class Boundary extends Component<{ code: string; fallback: ReactNode; children: ReactNode }, { failed: boolean; code: string }> {
  override state = { failed: false, code: this.props.code };
  static getDerivedStateFromProps(props: { code: string }, state: { failed: boolean; code: string }) {
    return props.code === state.code ? null : { failed: false, code: props.code };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const quiet = () => undefined;

export function OpenUIBlock({ code, closed, streaming, onAction, onOpenLink, fallback }: FenceBlock) {
  // Buttons and fields wait while the reply arrives AND while the turn runs (a message that has ended is not a turn that has),
  // and after a press has sent, until the turn changes: one send per press, so a double click sends once.
  const turnLive = useContext(TurnLiveContext);
  // `sentIn` is the turn change the send was made in: it holds until the turn changes again (`turns` counts the changes).
  const turnsSeen = useRef({ live: turnLive, turns: 0 });
  if (turnsSeen.current.live !== turnLive) turnsSeen.current = { live: turnLive, turns: turnsSeen.current.turns + 1 };
  const turns = turnsSeen.current.turns;
  const [sentIn, setSentIn] = useState<number | undefined>(undefined);
  const sent = sentIn === turns;
  const live = streaming || turnLive || sent;
  const arriving = streaming && !closed;
  const tooBig = code.length > MAX_BLOCK;
  const selected = useContext(ReplyLibrary);
  const ok = useMemo(() => !tooBig && (arriving || drawable(code, selected)), [code, arriving, tooBig, selected]);
  // What a press may still do, set only for the moment OpenUI runs that press's action: send its one message, open
  // its one link (a plan of several @OpenUrl steps opens the first that may open, never a tab per step).
  const pending = useRef<{ text?: string; open: boolean } | undefined>(undefined);
  const sentRef = useRef(false);
  sentRef.current = sent;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const latest = useRef({ onAction, onOpenLink });
  latest.current = { onAction, onOpenLink };
  const canSend = onAction !== undefined;
  const canOpen = onOpenLink !== undefined;
  const accent = useContext(AccentContext);
  const paint = useMemo(() => accent && faceAccentPaint(accent), [accent]);
  // A link in a card's text opens through the host, by the link rule (`Link`); it is the host's own `onOpenLink`.
  const open = useCallback((url: string) => latest.current.onOpenLink?.(url), []);
  const api = useMemo<BlockApi>(
    () => ({
      live,
      canSend,
      canOpen,
      open,
      press(event, text, run) {
        if (event.nativeEvent.isTrusted !== true) return;
        if (sentRef.current) return;
        pending.current = { text, open: true };
        try {
          const ran = run() as Promise<unknown> | undefined;
          if (ran !== undefined && typeof ran.catch === "function") ran.catch(quiet);
        } finally {
          pending.current = undefined;
        }
      },
    }),
    [live, canSend, canOpen, open],
  );
  const handle = useCallback((event: ActionEvent) => {
    const press = pending.current;
    if (press === undefined) return;
    if (event.type === "continue_conversation") {
      const text = press.text;
      press.text = undefined;
      if (text !== undefined && latest.current.onAction !== undefined) {
        // One send per press: later presses wait until the turn changes. A host whose send comes back refused (it returns
        // `false`, or a promise that settles `false` or rejects) lets the person press again.
        sentRef.current = true;
        setSentIn(turnsRef.current);
        const release = () => {
          sentRef.current = false;
          setSentIn(undefined);
        };
        try {
          const out = latest.current.onAction(text) as unknown;
          if (out === false) release();
          else if (out !== null && typeof out === "object" && typeof (out as Promise<unknown>).then === "function") (out as Promise<unknown>).then((ok) => ok === false && release(), release);
        } catch {
          release();
        }
      }
    } else if (event.type === "open_url" && press.open) {
      const url = safeLink(typeof event.params?.url === "string" ? event.params.url : undefined);
      if (url !== undefined && latest.current.onOpenLink !== undefined) {
        press.open = false;
        latest.current.onOpenLink(url);
      }
    }
  }, []);
  if (!ok) return <>{fallback}</>;
  return (
    <Boundary code={code} fallback={fallback}>
      <section className="cl-conv-ui" aria-label={selected === library ? UI.region : windowText("moss.conversation.ui.interactiveReply")} data-live={streaming || undefined} data-accent={accent}
        data-ink={paint?.ink} data-light={paint?.light} data-dark={paint?.dark}>
        <BlockContext.Provider value={api}>
          <Renderer.Root response={code} library={selected} isStreaming={streaming} onAction={handle} onError={quiet} publishObservability={false}>
            <Renderer.Content className="cl-conv-ui__content" />
          </Renderer.Root>
        </BlockContext.Provider>
      </section>
    </Boundary>
  );
}

/** `MarkdownText`'s `renderFence` for OpenUI Lang: a block tagged `openui-lang` draws live; any other stays code. */
export function openUIFence(block: FenceBlock): ReactNode | undefined {
  return block.language === FENCE_TAG ? <OpenUIBlock {...block} /> : undefined;
}
