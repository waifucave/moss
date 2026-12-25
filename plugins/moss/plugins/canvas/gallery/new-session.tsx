// The new session page over sample data (invented names): every environment, folder, branch and repository a real one would list. In the
// shell's gallery it stands in the whole window; nothing here starts anything.
import { useState } from "react";
import { NewSessionPage, type StartMenu } from "../client/NewSessionPage";
import { startSource } from "../client/start";
import { BACKENDS, OPTIONS } from "./fixtures";
import { SampleMicrophone } from "./microphone";

const folder = (name: string, more: Record<string, unknown> = {}) => ({ token: `t-${name}`, name, ...more });
const RECENT = [folder("web-app", { repository: true, branch: "main" }), folder("docs-site", { repository: true, branch: "spring-notes" }), folder("api-server", { repository: true, branch: "main" }), folder("photo-sorter")];
const HOME = [...RECENT.map((f) => folder(f.name)), folder("garden-planner"), folder("mobile-app"), folder("recipes"), folder("weather-widget")];
const calls: Record<string, (p: { at?: string; backend?: string }) => unknown> = {
  "computer.list": () => ({ computers: [{ name: "Studio", link: "self", level: "ask-risky" }, { name: "Laptop", state: "online" }, { name: "Workshop PC", state: "offline" }] }),
  "agent.backends": () => ({ backends: BACKENDS.map((b) => ({ ...b, canOrchestrate: b.id === "moss-code" || b.id === "claude-code" })) }),
  "agent.recent": () => ({ backend: "moss-code", model: "anthropic/claude-opus-5-5", effort: "high", computer: "Studio" }),
  "agent.options": (p) => OPTIONS[p.backend!] ?? { backend: p.backend, known: false, models: [] },
  "agent.folders": (p) => (p.at === undefined
    ? { home: true, folders: HOME, recent: RECENT, more: false }
    : { folder: RECENT[0], folders: [folder("src"), folder("public")], more: false, git: { repository: "web-app", branch: "main", branches: [{ name: "main" }, { name: "checkout-form" }, { name: "release" }] } }),
  "agent.repositories": () => ({ signedIn: true, more: false, repositories: [{ repo: "acme/web-app", folder: RECENT[0] }, { repo: "acme/api-server", private: true }, { repo: "acme/design-tokens" }, { repo: "acme/status-page" }] }),
};

export const SAMPLE_DOOR = async (method: string, params: unknown): Promise<unknown> => { const c = calls[method]; if (c === undefined) throw new Error(`the sample has no ${method}`); return c(params as never); };

export function NewSessionSample({ menu, words = "", chat, isPrivate, windows = false, news, belowRef, compose }: { news?: boolean; compose?: { words: string; onWords: (words: string) => void }; menu?: StartMenu; words?: string; chat?: boolean; isPrivate?: boolean; windows?: boolean; belowRef?: (el: HTMLElement | null) => void }) {
  const [source] = useState(() => startSource(SAMPLE_DOOR));
  const [draft, setDraft] = useState(words);
  return <NewSessionPage {...(news ? { onNews: () => undefined } : {})} mic={() => <SampleMicrophone />} belowRef={belowRef} source={source} draft={compose?.words ?? draft} onDraft={compose?.onWords ?? setDraft} {...(compose !== undefined ? { compose: { onPage: () => undefined } } : {})} onStarted={() => undefined} onProject={() => undefined} onSend={async () => undefined} onAddEnvironment={() => undefined} greeting="What shall we build?" personName="Sam" hour={20} windows={windows} {...(menu !== undefined ? { initialMenu: menu } : {})} {...(chat ? { initialChat: true } : {})} {...(isPrivate ? { initialPrivate: true } : {})} />;
}
