// What the island's entries read from the app, until lane E's runtime gives them `usePluginApi()`, `useApprovals()`,
// `<Spot>` and the surface host. One context, so the gallery and the tests hand a stand-in and E-M1 hands the real
// thing, and the components the manifest names (`IslandApp`, `DevicesTabEntry`) take only their `EntryProps`.
//
// Each field says what it stands for in lane B's contracts (`packages/plugin-sdk/src/api/*.ts` on `lane/b-m0`).

import { createContext, useContext, useMemo, type ReactElement } from "react";
import type { Mood } from "@waifucave/moss-plugin-sdk/ui";
import { setTranslator, type Translator } from "../strings";
import type { CardFacePins, IslandCard, QuestionCard } from "../model/cards";
import type { SurfaceEnvironment } from "../model/placement";
import type { IslandTabEntry } from "./Island";
import type { LineSource } from "./Lines";
import { IslandSurface, type SurfaceHostApi } from "./IslandSurface";

export interface IslandHost {
  /** The display the island hangs on, and the OS and session: the surface host's (lane E, and its add-on for the
   *  camera housing). */
  environment: SurfaceEnvironment;
  /** Opens and moves the island's window, and passes clicks outside its regions through (lane E). */
  window?: SurfaceHostApi;
  /** Every pending card, oldest first: `useApprovals()` for the sealed ones (ids, computers, options), and the
   *  questions, whose text is the island's to show (§5.5; the source of question cards is a question for B). */
  cards: readonly IslandCard[];
  /** How many bots are working: `bots.watch`'s states. */
  working?: number;
  /** The `island.tab` entries after Needs you, in their order: `<Spot name="island.tab">`, one entry at a time. */
  tabs?: readonly IslandTabEntry[];
  /** The plugins' lines (`island.line`): the point's entries and a call of an entry's handler, off the plugin API. */
  lines?: LineSource;
  /** `bots.read`: a bot's name for its id, for a line that names a bot. */
  botName?: (id: string) => string | undefined;
  botFace?: (id: string) => CardFacePins | undefined;
  botMood?: (id: string) => Mood | undefined;
  /** `bots.read`: the bots, so another plugin named as one gets no tab. */
  bots?: readonly { id: string; name: string }[];
  onAnswerQuestion?: (card: QuestionCard, answers: Record<string, string>) => Promise<boolean> | boolean | void;
  /** `shell.control`: shows a coding agent's session in MOSS Code, on the person's press; whether it did. */
  openSession?: (session: string) => Promise<boolean>;
  reducedMotion?: boolean;
  /** The app's translator for this plugin's keys (lane E's `useT()`): the words in the user's language, English for a
   *  key it lacks. Absent, English. */
  t?: Translator;
}

export const IslandHostContext = createContext<IslandHost | null>(null);

/** The host, with its translator installed for the island's words before anything below renders. */
export function useIslandHost(): IslandHost | null {
  const host = useContext(IslandHostContext);
  setTranslator(host?.t ?? null);
  return host;
}

/** What lane B's `EntryProps` hands every entry: its spot's props, the part's tokens, and which entry it is. */
export interface IslandEntryProps<P> {
  props: P;
  tokens?: Readonly<Record<string, unknown>>;
  entry?: { pluginId: string; id: string; spot: string; key?: string };
}

/** The `app.surface` entry: the island, placed for this display and OS. */
export function IslandApp(_: IslandEntryProps<{ surface: string }>): ReactElement | null {
  const host = useIslandHost();
  const bots = host?.bots;
  const botNames = useMemo(() => bots?.flatMap((b) => [b.name, b.id]), [bots]);
  if (!host) return null;
  return (
    <IslandSurface
      environment={host.environment}
      cards={host.cards}
      working={host.working}
      tabs={host.tabs}
      botNames={botNames}
      lines={host.lines}
      botName={host.botName}
      botFace={host.botFace}
      botMood={host.botMood}
      host={host.window}
      onAnswerQuestion={host.onAnswerQuestion}
      reducedMotion={host.reducedMotion}
    />
  );
}
