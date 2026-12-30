// The OK as a card through the approval broker (spec §5.1, §5.6; C's ApprovalBroker): a `plugin-ok` card with the OK's
// text from the built-in tables, a checkbox per child, and approve or deny. It never expires (rule 6): only the user's
// deny refuses the plugin. The card's id comes from the broker's `requested` event, which names the plugin.
import type { SealedValue } from "@waifucave/moss-protocol";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { OkCardRaiser } from "./core";
import { ContractError } from "../contracts/common";
import type { CardWords } from "../approvals/card-words";
import type { OkWords } from "./ok-words";
import { verbs } from "../approvals/verbs";
import type { MossApprovalRequest } from "../approvals/broker";
import { wishNow, type Wish } from "../approvals/wanted-by";
import { describedAct, nameInLine } from "../approvals/title-name";

/** The longest line a card's list holds (the protocol's sealed list item) and the most lines. */
export const CARD_LINE_MAX = 4000;
export const CARD_LINES_MAX = 200;

/** A Claude marketplace entry has no MOSS registry id or children. Show the exact
 *  spec and scope, and keep the separate consent for background programs. */
export function claudeInstallCard(spec: string, source: string, scope: "local" | "project" | "user", cwd?: string,
  language = Intl.DateTimeFormat().resolvedOptions().locale): MossApprovalRequest {
  const ja = language.startsWith("ja");
  // A repository address can include credentials or signed query parameters.
  let origin = source;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    const url = new URL(source);
    url.username = url.password = url.search = url.hash = "";
    origin = url.href;
  }
  const title = ja ? "プラグインをインストールして有効にしますか？" : "Install and turn on a plugin?";
  const where = scope === "user" ? (ja ? "すべてのフォルダ" : "All folders")
    : scope === "local" ? (ja ? "このフォルダ（自分のみ）" : "This folder, just for you")
    : (ja ? "このフォルダ（共有）" : "This folder, shared");
  const reach = ja ? "このプラグインはスキルやツールを追加し、コマンドを実行する場合があります。"
    : "This plugin may add skills and tools and run commands.";
  return {
    kind: "plugin-ok", origin: "user", effect: "other", computers: [],
    options: ja ? verbs("インストール", "キャンセル") : verbs("Install", "Cancel"),
    words: {
      title, line: ja ? "Claude 形式のプラグインを有効にします。" : "This will turn on a Claude-format plugin.",
      acts: ["source", "what"], labels: { source: ja ? "提供元" : "Marketplace source", what: ja ? "プラグインと適用範囲" : "Plugin and scope" },
    },
    fields: {
      source: { type: "text", text: origin },
      title: { type: "text", text: title },
      what: { type: "list", items: cardLines([spec, where, ...(scope !== "user" && cwd ? [cwd] : []), reach]) },
    },
  };
}

/** The OK's lines as a card holds them: a line over `CARD_LINE_MAX` is split, never cut, each part saying which it is
 *  ("(2 of 3)"), so a long command shows whole. More lines than a card holds is refused, with why: never a card that
 *  fails to show, or one that hides the end. */
export function cardLines(lines: readonly string[], max = CARD_LINE_MAX, most = CARD_LINES_MAX): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (line.length <= max) {
      out.push(line);
      continue;
    }
    // Room for the markers ("(12 of 12) " and " (continued below)").
    const room = max - 40;
    const parts: string[] = [];
    let rest = line;
    while (rest.length > room) {
      let cut = rest.lastIndexOf(" ", room);
      if (cut < room / 2) cut = room;
      // Never half a surrogate pair.
      if (/[\ud800-\udbff]/.test(rest[cut - 1] ?? "")) cut--;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    parts.push(rest);
    const n = parts.length;
    parts.forEach((part, i) => out.push(`${i > 0 ? `(${i + 1} of ${n}) ` : ""}${part}${i < n - 1 ? ` (${i === 0 ? `1 of ${n}, ` : ""}continued below)` : ""}`));
  }
  if (out.length > most) throw new ContractError("invalid", `its OK card would need ${out.length} lines, more than a card shows (${most}); nothing was installed`);
  return out;
}

/** The small card that connects something MOSS knows by itself, in the shape of every card: its picture and the question, one sentence of who wants
 *  it and what for, the one short line somebody must know before the press (`before`), Connect and Not now; all else is in its details. `computer`: it is about that one's app; `home`: the one a
 *  screen asks for its picture. */
export function connectCard(o: { row: string; name: string; does: string; before: string; more: string }, wish: Wish | undefined, computer?: string, home?: string): MossApprovalRequest {
  // The bot is named by the name the person gave it; anybody else is named here.
  const named = wish?.bot !== undefined, why = describedAct(wish?.why);
  return {
    kind: "plugin-ok", origin: "user", computers: computer !== undefined ? [computer] : home !== undefined ? [home] : [], effect: "other", options: verbs("Connect", "Not now"),
    ...(wish?.session === undefined ? {} : { session: wish.session }), ...(wish?.bot === undefined ? {} : { bot: wish.bot }),
    access: { kind: "app", row: o.row, name: o.name, title: `Connect ${o.name}?` },
    words: {
      title: `Connect ${o.name}?`, does: o.does, acts: ["reason"], labels: { reason: "Next", detail: "What it does" },
      ...(wish === undefined || named ? {} : { by: wish.by }), ...(why === undefined ? {} : { described: { text: wish!.why } }),
    },
    fields: {
      title: { type: "text", text: `Connect ${o.name}?` }, reason: { type: "text", text: o.before }, detail: { type: "text", text: `${o.more}${computer === undefined ? "" : ` This is on ${computer}.`}` },
      ...(computer === undefined ? {} : { computer: { type: "text" as const, text: computer } })
    },
  };
}

/** The small card for a service the person sets up by hand, once: its yes opens the steps, on this computer or on the phone it was given on, and
 *  turns nothing on. The line in view says where they are, for a device that opens nothing. */
export function setUpCard(o: { row: string; name: string; about: string; asks: string; computer: string }, wish: Wish | undefined): MossApprovalRequest {
  const card = connectCard({ row: o.row, name: o.name, does: `use ${o.name}`, before: `The steps are in Settings, Plugins, ${o.name}, on ${o.computer}.`, more: `${o.about} ${o.asks}` }, wish, o.computer);
  const title = `Set up ${o.name}?`;
  return {
    ...card, options: verbs("Set up", "Not now"), access: { ...card.access!, title },
    words: { ...card.words!, title }, fields: { ...card.fields, title: { type: "text", text: title } },
  };
}

export interface OkText {
  /** The plugin's name. */
  title: string;
  /** The OK's lines (`describeOk`): what it is, what it adds, what it reaches. */
  lines: readonly string[];
  /** Who wrote it, from the core's record (§5.6). */
  source: string;
  /** The same for the person who reads the card (`ok-words.ts`); the lines above that these say plainly stand in `detail`. */
  words?: OkWords;
}

/** The broker the OK cards ask on: its `request` (with `onCard`, which names this request's card) and `get`. The daemon
 *  passes one bound late (`lateApprovalBroker`): its broker starts with the computer node, after the registry. */
export type OkCardBroker = Pick<ApprovalBroker, "request" | "get">;

/** `onApproved` runs on this computer when the user approves its OK card (on whichever of their clients answered it),
 *  after the registry has the answer: never for an OK record that arrives by sync. Lane J ticks the plugin's local MCP
 *  servers here with it (the controller's ruling: each computer keeps its own ticks; a synced copy isn't ticked). */
export function brokerOkCards(broker: OkCardBroker, describe: (id: string) => OkText, onApproved?: (pluginId: string) => void, log?: (line: string) => void, home?: () => string | undefined): OkCardRaiser {
  return {
    raise(req, answered, opts) {
      const text = describe(req.id);
      let items: string[];
      try {
        items = cardLines(text.words?.what ?? text.lines);
      } catch (err) {
        return Promise.reject(err);
      }
      const fields: Partial<Record<"title" | "what" | "source" | "reason" | "detail", SealedValue>> = {
        title: { type: "text", text: text.words?.title ?? text.title },
        what: { type: "list", items },
        source: { type: "text", text: text.source },
        ...(text.words?.reason === undefined ? {} : { reason: text.words.reason }),
        ...(text.words === undefined || text.words.detail.length === 0 ? {} : { detail: { type: "list" as const, items: cardLines(text.words.detail) } }),
      };
      // (Where it is from is a sentence of `what` whenever that isn't the person.)
      const words: CardWords = text.words === undefined ? { title: "Turn on a plugin?", does: `turn on ${nameInLine(text.title) ?? "this plugin"}`, acts: ["what"] } : { ...text.words.two, labels: { what: "What it is", detail: "In technical words" }, said: ["source", "detail"] };
      const small = text.words?.small, wish = wishNow();
      return new Promise<string>((resolve, reject) => {
        let cardId: string | undefined;
        // This request's own card, by `onCard` (never matched by kind or plugin: two at once would share them).
        const shown = (id: string) => {
          if (cardId !== undefined) return;
          cardId = id;
          resolve(id);
        };
        // A connector alone is no plugin to the person: its card names none, so the apps show no inner name and offer no Review of its files.
        const request: MossApprovalRequest = small !== undefined ? connectCard(small, wish, undefined, home?.()) : {
          kind: "plugin-ok", origin: "user", computers: [], effect: "other", ...(text.words?.service === true ? {} : { pluginId: req.id }), fields, words,
          // Its own ticks are part of the answer: Allow then, for the ticked ones.
          ...(req.children.length > 0 ? {} : { options: text.words?.service === true ? verbs("Connect", "Not now") : verbs("Turn on") }),
          ...(req.children.length > 0 ? { children: req.children } : {}),
        };
        broker.request(request, { onCard: shown, held: true, ...(opts?.signal !== undefined ? { signal: opts.signal } : {}) }).then((d) => {
          if (d.by !== "card") {
            // Withdrawn or cancelled: the plugin stays found. A request that never showed a card says so, rather
            // than leaving its caller waiting.
            if (cardId === undefined) reject(new ContractError("refused", `${req.id}'s OK card wasn't shown`));
            return;
          }
          if (cardId === undefined && d.cardId !== undefined) shown(d.cardId);
          const children = d.cardId === undefined ? undefined : broker.get(d.cardId)?.children;
          answered({ approved: d.allowed, ...(children === undefined ? {} : { children }) });
          if (d.allowed) {
            try {
              onApproved?.(req.id);
            } catch (err) {
              // Another lane's hook: its failure never undoes the OK, and it's logged (#376's review).
              log?.(`plugins: after ${req.id}'s OK, its approve hook failed: ${(err as Error)?.message ?? String(err)}`);
            }
          }
        }, (err: unknown) => {
          // No broker here (its cards aren't up): the caller hears why.
          if (cardId === undefined) reject(err);
        });
      });
    },
  };
}
