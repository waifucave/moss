import { windowText } from "../../window-text";
import { useTriggerAction } from "@openuidev/react-lang";
import { useContext, useState, type ReactNode } from "react";
import { Link } from "../../Link";
import { safeLink } from "../../links";
import { BlockContext } from "../block-context";
import { words } from "../components";

export const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
export const texts = (v: unknown) => list(v).map(words);
export const entries = (v: unknown): Record<string, unknown>[] => list(v).flatMap(item =>
  item && typeof item === "object" && "props" in item && item.props && typeof item.props === "object" ? [item.props as Record<string, unknown>] : []);
export const input = "cl-conv-ui__input";
export const button = "cl-conv-ui__button";
export const row = "cl-code-row";
export const group = "cl-code-group";

export function Source({ url, children = windowText("moss.conversation.dynamic.source") }: { url: unknown; children?: ReactNode }) {
  const block = useContext(BlockContext);
  const href = safeLink(words(url));
  return href && block.canOpen && !block.live ? <Link href={href} onOpenLink={block.open}>{children}</Link> : null;
}

// A request goes through precisely the same trusted press and turn gate as Button.
export function Ask({ label, message }: { label: string; message: string }) {
  const block = useContext(BlockContext);
  const trigger = useTriggerAction();
  return <button type="button" className={button} disabled={block.live || !block.canSend || !message}
    onClick={e => block.press(e, message, () => trigger(label))}>{label}</button>;
}

export function CopyText({ text }: { text: string }) {
  const block = useContext(BlockContext);
  const [last, setLast] = useState<{ text: string; ok: boolean }>();
  return <span className={row}>
    <button type="button" className={button} disabled={block.live || !text} onClick={e => block.press(e, text, async () => {
      try {
        await navigator.clipboard.writeText(text);
        setLast({ text, ok: true });
      } catch {
        setLast({ text, ok: false });
      }
    })}>{windowText("moss.conversation.ui.copy")}</button>
    <small role="status">{last?.text === text && (last.ok ? windowText("moss.conversation.ui.copied") : windowText("moss.conversation.ui.copyManually"))}</small>
  </span>;
}

export function Pager({ index, total, move }: { index: number; total: number; move: (i: number) => void }) {
  const { live } = useContext(BlockContext);
  if (total < 2) return null;
  return <div className={row}>
    <button type="button" className={button} disabled={live || index <= 0} onClick={() => move(index - 1)}>{windowText("moss.conversation.ui.previous")}</button>
    <output>{index + 1} / {total}</output>
    <button type="button" className={button} disabled={live || index >= total - 1} onClick={() => move(index + 1)}>{windowText("moss.conversation.ui.next")}</button>
  </div>;
}

export function Carousel({ slides }: { slides: ReactNode[] }) {
  const [page, setPage] = useState(0);
  const index = Math.min(page, slides.length - 1);
  const [start, setStart] = useState<number>();
  const { live } = useContext(BlockContext);
  return <div className={group} onTouchStart={e => setStart(e.touches[0]?.clientX)} onTouchEnd={e => {
    const delta = (e.changedTouches[0]?.clientX ?? 0) - (start ?? 0);
    if (!live && start !== undefined && Math.abs(delta) > 48) setPage(Math.max(0, Math.min(slides.length - 1, index - Math.sign(delta))));
    setStart(undefined);
  }}>
    {slides.map((slide, i) => <div key={i} hidden={index !== i}>{slide}</div>)}
    <Pager index={index} total={slides.length} move={setPage} />
  </div>;
}
