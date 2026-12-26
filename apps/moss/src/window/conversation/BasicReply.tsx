import { windowText } from "../window-text";
import { knownSite } from "./knownSites";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { faceAccentPaint } from "@waifucave/moss-plugin-sdk/ui/faces";
import { safeLink, targetOf } from "../../../../../plugins/moss/plugins/conversation/client/links";
import type { FenceBlock } from "../../../../../plugins/moss/plugins/conversation/client/Markdown";
import { AccentContext } from "../../../../../plugins/moss/plugins/conversation/client/openui/block-context";
import { deltaX, fitZoom, parseBasicReply, project, type Photo, type Place } from "../../shared/basic-reply";
import type { Message } from "../../shared/view";
import { bridge } from "../bridge";
import { FilePreview } from "../SideStrip";
import { SessionBlock } from "./SessionBlock";

function Places({ places }: { places: Place[] }) {
  const [picked, pick] = useState(0);
  const [zoom, setZoom] = useState(() => fitZoom(places));
  const [tiles, show] = useState<Record<string, string>>({});
  const [requested, request] = useState(false);
  const [loading, wait] = useState(false);
  const serial = useRef(0);
  const [nativeFailed, nativeFailure] = useState(false);
  const native = navigator.platform?.startsWith("Mac") && !!bridge().showPlaces && !nativeFailed;
  const center = project(places[picked]!, zoom);
  center.x %= 2 ** zoom;
  const move = (index: number, level: number, load = requested) => {
    pick(index); setZoom(level);
    if (!load) return;
    request(true); wait(true); show({});
    const ticket = ++serial.current;
    const { x, y } = project(places[index]!, level);
    void (bridge().streetTiles?.(level, x % 2 ** level, y) ?? Promise.resolve({})).catch(() => ({})).then(result => {
      if (ticket === serial.current) { show(result); wait(false); }
    });
  };
  return <div className="basic-map">
    <div className="basic-map__view" role="group" aria-label={windowText("moss.bots.mapOfPlaces")}>
      {Object.entries(tiles).map(([key, url]) => {
        const [x, y] = key.split(",").map(Number);
        return <img alt="" key={key} src={url} draggable={false} style={{ left: `calc(50% + ${(x! - center.x) * 256}px)`, top: `calc(50% + ${(y! - center.y) * 256}px)` }} />;
      })}
      {places.map((p, i) => {
        const point = project(p, zoom);
        return <button key={i} type="button" className="basic-map__pin" aria-label={p.title} aria-pressed={i === picked}
          tabIndex={-1} style={{ left: `calc(50% + ${256 * deltaX(point.x - center.x, zoom)}px)`, top: `calc(50% + ${256 * (point.y - center.y)}px)` }}
          onClick={() => move(i, zoom)}>{i+1}</button>;
      })}
      <div className="basic-map__zoom">
        <button type="button" aria-label={windowText("moss.bots.zoomIn")} disabled={zoom === 18} onClick={() => move(picked, zoom + 1)}><MossIcon name="plus" size={18} /></button>
        <button type="button" aria-label={windowText("moss.bots.zoomOut")} disabled={zoom === 1} onClick={() => move(picked, zoom - 1)}><MossIcon name="minus" size={18} /></button>
      </div>
      <div className="basic-map__more">
        {native && <button type="button" onClick={async e => {
          if (e.nativeEvent.isTrusted && !await bridge().showPlaces?.(places).catch(() => false)) nativeFailure(true);
        }}>{windowText("moss.bots.exploreInAppleMaps")} <MossIcon name="open" size={14} /></button>}
        {!Object.keys(tiles).length && <button type="button" data-load-streets="" disabled={loading} onClick={() => move(picked, zoom, true)}>
          {loading ? windowText("moss.bots.loadingStreets") : requested ? windowText("moss.bots.streetsUnavailableTryAgain") : windowText("moss.bots.showStreets")}
        </button>}
      </div>
      {Object.keys(tiles).length > 0 && <button className="basic-map__source" type="button" onClick={() => void bridge().openLink("https://www.openstreetmap.org/copyright")}>© OpenStreetMap contributors</button>}
    </div>
    {places.map((p,i) => <div key={i} className="basic-session basic-place" data-picked={i === picked || undefined}>
      <button type="button" className="basic-place__go" aria-pressed={i === picked} onClick={() => move(i, zoom)}>
        <span className="basic-place__number">{i + 1}</span>
        <span className="basic-session__words"><span className="basic-session__name">{p.title}</span>{p.caption && <small><span className="basic-session__name">{p.caption}</span></small>}</span>
      </button>
      <button type="button" className="basic-place__open" aria-label={windowText("moss.bots.named.openMap", { title: p.title, app: native ? "Apple Maps" : "OpenStreetMap" })} title={native ? windowText("moss.bots.openInAppleMaps") : windowText("moss.bots.openInOpenStreetMap")} onClick={async e => {
        if (!e.nativeEvent.isTrusted) return;
        if (native && await bridge().showPlaces?.([p]).catch(() => false)) return;
        void bridge().openLink(`https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=16/${p.lat}/${p.lon}`);
      }}><MossIcon name="open" size={16} /></button>
    </div>)}
  </div>;
}

/** Photos side by side to swipe through, each a card on a bubble's ground: the photo, and its words right under it. The row runs on to both
 *  edges of the page, so a card is only cut where the page ends. */
function Photos({ photos, message, bot }: { photos: Photo[]; message: Message; bot: string }) {
  const [missing, setMissing] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const preview = useContext(FilePreview);
  useLayoutEffect(() => {
    const el = strip.current, page = el?.closest<HTMLElement>(".messages, .file-talk"), at = el?.parentElement;
    if (!el || !page || !at || typeof ResizeObserver !== "function") return;
    const lay = (): void => {
      const p = page.getBoundingClientRect(), a = at.getBoundingClientRect();
      if (a.width === 0) return;
      el.style.setProperty("--before", `${Math.max(0, a.left - p.left)}px`);
      el.style.setProperty("--after", `${Math.max(0, p.right - a.right)}px`);
      el.style.setProperty("--room", `${a.width}px`);
      // The last card comes to rest at the end of the conversation's column.
      const column = at.closest(".messages__block")?.getBoundingClientRect() ?? a;
      el.style.setProperty("--rest", `${Math.max(0, p.right - column.right)}px`);
    };
    lay();
    const seen = new ResizeObserver(lay);
    // The page's own size: its column can stay as wide as it is while the page around it changes.
    seen.observe(page, { box: "border-box" });
    seen.observe(at);
    return () => seen.disconnect();
  }, []);
  /** A mouse has no swipe of its own: it pulls the row. */
  const pull = useRef<{ x: number; left: number; moved: boolean } | undefined>(undefined);
  const open = async (item: Photo): Promise<void> => {
    const image = message.files?.find(f => f.n === item.file && f.kind === "image");
    if (image !== undefined && preview !== undefined) { preview({ ...image, ...(message.seq !== undefined ? { seq: message.seq } : {}) }); return; }
    if (image?.seq === undefined) return;
    const result = await bridge().openReplyFile?.(bot, image.seq, item.file, "open").catch(() => undefined);
    setMissing(result?.ok !== true);
  };
  return <div className="basic-photos" role="group" aria-label={windowText("moss.bots.photos")}>
    <div className="basic-photos__track" ref={strip}
      onPointerDown={e => { if (e.pointerType === "mouse" && e.button === 0) pull.current = { x: e.clientX, left: e.currentTarget.scrollLeft, moved: false }; }}
      onPointerMove={e => {
        const p = pull.current;
        if (p === undefined || (!p.moved && Math.abs(e.clientX - p.x) < 5)) return;
        if (!p.moved) { p.moved = true; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.dataset.pulled = ""; }
        e.currentTarget.scrollLeft = p.left - (e.clientX - p.x);
      }}
      onPointerUp={e => { const el = e.currentTarget, p = pull.current; delete el.dataset.pulled; if (p?.moved !== true) pull.current = undefined; }}
      onPointerCancel={e => { delete e.currentTarget.dataset.pulled; pull.current = undefined; }}
      onClickCapture={e => { if (pull.current?.moved === true) { e.preventDefault(); e.stopPropagation(); } pull.current = undefined; }}>
      {photos.map((item, n) => {
        const image = message.files?.find(f => f.n === item.file && f.kind === "image"), label = item.title ?? image?.name ?? windowText("moss.bots.dynamic.photo");
        return <button className="basic-photos__open" type="button" key={n} aria-label={[`Open ${label}`, item.caption].filter(Boolean).join(", ")} onClick={e => { if (e.nativeEvent.isTrusted) void open(item); }}>
          {image?.preview ? <img alt="" src={image.preview} draggable={false} /> : <span className="basic-photos__none">{windowText("moss.bots.photoUnavailable")}</span>}
          {item.title !== undefined || item.caption !== undefined ? <span className="basic-photos__words">{item.title}{item.caption && <small>{item.caption}</small>}</span> : null}
        </button>;
      })}
    </div>
    {missing && <small role="alert">{windowText("moss.bots.couldnTOpenThisPhoto")}</small>}
  </div>;
}

/** The messages round a started session's own block that leave it out, so that it doesn't stand twice at its start: "message session". */
export const RepeatedSessions = createContext<ReadonlySet<string>>(new Set());
/** So near its start a session the bot shows is the same one said twice. */
const SAME_START = 2 * 60_000;
/** Round each started session's block, up to a word of the person's and no further off than that: later the bot shows it again on purpose. */
export function repeatedSessions(messages: readonly Pick<Message, "id" | "from" | "at" | "opened">[]): ReadonlySet<string> {
  const out = new Set<string>(), seen = new Set<string>();
  for (const [i, start] of messages.entries()) {
    if (start.opened === undefined) continue;
    // Its block is there already: one is enough.
    if (seen.has(start.opened)) { out.add(`${start.id} ${start.opened}`); continue; }
    seen.add(start.opened);
    for (const step of [-1, 1]) for (let j = i + step; j >= 0 && j < messages.length; j += step) {
      const m = messages[j]!;
      if (m.from === "user" || Math.abs(m.at - start.at) > SAME_START) break;
      if (m.opened === undefined) out.add(`${m.id} ${start.opened}`);
    }
  }
  return out;
}

export function BasicReply({ fence, message, bot }: { fence: FenceBlock; message: Message; bot: string }) {
  const accent = useContext(AccentContext), repeated = useContext(RepeatedSessions);
  const paint = accent && faceAccentPaint(accent);
  if (!fence.closed && fence.streaming) return null;
  const block = parseBasicReply(fence.code);
  if (!block) return <>{fence.fallback}</>;
  // A choice from before questions had their own card: its words.
  if (block.type === "choices") return <div className="bubble bubble--bot cl-conv-md" data-bubble="bot" data-part="choices"><ul>{block.items.map((text, i) => <li key={i}>{text}</li>)}</ul></div>;
  const live = fence.streaming;
  return <section className="cl-conv-ui basic-reply" data-part={block.type} data-accent={accent}
    data-ink={paint?.ink} data-light={paint?.light} data-dark={paint?.dark}>
    {block.type === "links" && block.items.map(({title,caption,url},i) => {
      const href = safeLink(url), known = href === undefined ? undefined : knownSite(href);
      // A session's block: the site takes the second line only where the bot says nothing of the page.
      return <button type="button" className="basic-session" key={i} title={href} disabled={live || !href}
        onClick={e => { if (e.nativeEvent.isTrusted && href) fence.onOpenLink?.(href); }}>
        <span className="basic-session__mark">{known !== undefined ? <span className="site-mark" data-site={known.site} aria-hidden="true" /> : <MossIcon name="globe" size={20} />}</span>
        <span className="basic-session__words"><span className="basic-session__name">{title}</span><small><span className="basic-session__name">{caption ?? (href && targetOf(href))}</span></small></span>
        <MossIcon name="open" size={16} />
      </button>;
    })}
    {block.type === "session" && block.items.filter((s) => !repeated.has(`${message.id} ${s.id}`)).map((s) => <SessionBlock key={s.id} session={s} />)}
    {block.type === "photos" && <Photos photos={block.items} message={message} bot={bot} />}
    {block.type === "map" && <Places places={block.items} />}
  </section>;
}
