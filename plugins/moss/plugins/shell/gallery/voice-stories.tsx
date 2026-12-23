// Settings, Voice in MOSS Code: MOSS Voice's own section, with every provider that writes down what is said. The names, prices and sentences are the
// providers' own (their moss.json); only their states are made up.
import { fakeApi, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useEffect, useRef, useState } from "react";
import fish from "../../fish-audio/moss.json" with { type: "json" };
import google from "../../model-google/moss.json" with { type: "json" };
import openai from "../../model-openai/moss.json" with { type: "json" };
import openrouter from "../../model-openrouter/moss.json" with { type: "json" };
import xai from "../../model-xai/moss.json" with { type: "json" };
import mac from "../../system-voice/moss.json" with { type: "json" };
import { VoiceSection } from "../../voice/client/section";
import { SettingsModal } from "../../settings/client/SettingsModal";
import { VALUES } from "../../settings/gallery/fixtures";
import type { Story } from "./story";

const noop = () => undefined;

interface State { ready?: true; used?: true; why?: string; needs?: "key" }
const entries = [mac, fish, google, openai, openrouter, xai].map((m) => m.contributes["moss.voice.providers"][0]!);
const noKey = (id: string): State => ({ needs: "key", why: `add your ${entries.find((e) => e.id === id)!.name} key in Settings first` });

const LANGUAGES = [{ value: "", title: "This environment's", now: true }, ...Object.entries({ de: "Deutsch", en: "English", es: "Español", fr: "Français", it: "Italiano", ja: "日本語" }).map(([value, title]) => ({ value, title }))];

function Voice({ states, about, press }: { states: Record<string, State>; about?: string; press?: string }) {
  const [runtime] = useState(() => {
    const listeners = entries.map((e) => ({ id: e.id, name: e.name, price: e.price, about: e.about, ready: false, ...states[e.id] }));
    const api = fakeApi({ pluginId: "moss/voice", host: { call: (async (name: string) => (name === "listeners" ? listeners : name === "languageChoices" ? LANGUAGES : { choices: [] })) as never, on: () => () => undefined } });
    return runtimeWith({ api: () => api });
  });
  const at = useRef<HTMLDivElement>(null);
  // The question mark of `about`, opened as a press opens it, once the list is there.
  useEffect(() => {
    if (about === undefined && press === undefined) return;
    const open = () => {
      const mark = about !== undefined ? at.current?.querySelector<HTMLButtonElement>(`[aria-label="More about ${about}"]`) : [...(at.current?.querySelectorAll<HTMLButtonElement>(".cl-voice-choice__pick, [data-pick-open]") ?? [])].find((b) => b.textContent === press);
      mark?.click();
      return mark != null;
    };
    if (open()) return;
    const seen = new MutationObserver(() => { if (open()) seen.disconnect(); });
    seen.observe(at.current!, { childList: true, subtree: true });
    return () => seen.disconnect();
  }, [about, press]);
  return <div ref={at}><TestLayer runtime={runtime}><VoiceSection /></TestLayer></div>;
}

function Page(props: { states: Record<string, State>; about?: string; press?: string }) {
  return (
    <SettingsModal
      section="moss-voice#settings" onSection={noop} onClose={noop} values={VALUES} onChange={noop} onOpenLanguage={noop} onOpenPluginManager={noop} onOpenPluginLogs={noop}
      onRemoveDevice={noop} onEditBot={noop} onMakeMain={noop} onPairBegin={noop} onPairJoin={noop} onPairCancel={noop}
      extraSections={[{ id: "moss-voice#settings", title: "Voice", render: () => <Voice {...props} /> }]}
    />
  );
}

const SOME: Record<string, State> = {
  system: { ready: true }, "fish-audio": { ready: true, used: true }, google: { ready: true }, openrouter: { ready: true },
  openai: { why: "set to an address of your own, which MOSS doesn't use for speech" }, xai: noKey("xai"),
};
const NONE: Record<string, State> = { system: { ready: true, used: true }, ...Object.fromEntries(["fish-audio", "google", "openai", "openrouter", "xai"].map((id) => [id, noKey(id)])) };

export const voiceStories: Story[] = [
  { id: "settings/voice", title: "Settings: Voice, who writes down what you say", notes: "One provider a line with its price; Fish Audio picked. xAI waits for a key: a press goes to where it is entered. OpenAI stands at an address of its own: a press says so.", width: 1060, height: 820, render: () => <Page states={SOME} /> },
  { id: "settings/voice-about", title: "Settings: Voice, one provider's question mark open", notes: "What it costs on whose account and where the words go, in one sentence.", width: 1060, height: 820, render: () => <Page states={SOME} about="OpenRouter" /> },
  { id: "settings/voice-why", title: "Settings: Voice, one that can't be picked, pressed", notes: "The reason stands under it until the next press.", width: 1060, height: 820, render: () => <Page states={SOME} press="OpenAI" /> },
  { id: "settings/voice-language", title: "Settings: Voice, the language being chosen", notes: "In the page, with a search, as Settings' other long lists.", width: 1060, height: 820, render: () => <Page states={SOME} press="Change" /> },
  { id: "settings/voice-no-keys", title: "Settings: Voice before any key", notes: "This Mac writes it down; a press on any other goes to where its key is entered.", width: 1060, height: 820, render: () => <Page states={NONE} /> },
];
