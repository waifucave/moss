import { windowText } from "../window-text";
import { knownSite } from "./knownSites";
import { createContext, useContext, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { faceAccentPaint } from "@waifucave/moss-plugin-sdk/ui/faces";
import { safeLink, targetOf } from "../../../../../plugins/moss/plugins/conversation/client/links";
import type { FenceBlock } from "../../../../../plugins/moss/plugins/conversation/client/Markdown";
import { AccentContext } from "../../../../../plugins/moss/plugins/conversation/client/openui/block-context";
import { deltaX, fitZoom, parseBasicReply, project, type Photo, type Place } from "../../shared/basic-reply";
import type { Message } from "../../shared/view";
import { bridge } from "../bridge";
import { BotReplyFiles } from "./BotReplyFiles";
import { blockRow, photoBlocks, type InRows } from "./photoRows";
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

/** A bot's `photos` block, as bots wrote them until 2026-12-27: its pictures under their titles, and the message's other ones after them. */
function Photos({ photos, message, bot }: { photos: Photo[]; message: Message; bot: string }) {
  const blocks = photoBlocks(message.text), own = JSON.stringify(photos), at = blocks.findLastIndex((b) => JSON.stringify(b) === own);
  return <BotReplyFiles row files={blockRow(at < 0 ? [photos] : blocks, Math.max(0, at), message.files ?? [])} bot={bot} {...(message.seq !== undefined ? { seq: message.seq } : {})} />;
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

export function BasicReply({ fence, message, bot }: { fence: FenceBlock; message: InRows; bot: string }) {
  const accent = useContext(AccentContext), repeated = useContext(RepeatedSessions);
  const paint = accent && faceAccentPaint(accent);
  if (!fence.closed && fence.streaming) return null;
  const block = parseBasicReply(fence.code);
  if (!block) return <>{fence.fallback}</>;
  // A choice from before questions had their own card: its words.
  if (block.type === "choices") return <div className="bubble bubble--bot cl-conv-md" data-bubble="bot" data-part="choices"><ul>{block.items.map((text, i) => <li key={i}>{text}</li>)}</ul></div>;
  const live = fence.streaming;
  // Its pictures were sent as the message's files: they stand under the words, with its titles.
  if (block.type === "photos" && message.below === true) return <section className="basic-reply" data-part="photos" hidden />;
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
