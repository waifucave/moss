// Keys and sign-ins in the gallery, and the Account page: the connected providers first, the rest behind "Add a provider" and its search.
import { useState } from "react";
import { SettingsModal } from "../client/SettingsModal";
import type { KeyRow, SettingsSection } from "../client/types";
import { VALUES } from "./fixtures";
import type { Story } from "./story";

const noop = () => undefined;
const said = async () => undefined;

const NAMES = ["Anthropic", "OpenAI", "Google", "Mistral", "Groq", "DeepSeek", "Fireworks", "Together", "OpenRouter", "Perplexity", "Cohere", "xAI", "Cerebras", "Hugging Face", "Fish Audio", "Moonshot", "Zhipu", "Nebius", "Novita", "SambaNova"];

/** Two connected (a key and a browser sign-in), the rest not: `item` names one of the rest, which opens them. */
export const KEY_ROWS: KeyRow[] = NAMES.map((name, i) => ({
  id: `moss/model-${name.toLowerCase().replace(/\s+/g, "-")}#0`,
  name,
  method: i === 1 ? "oauth-pkce" : "api-key",
  connected: i < 2,
  status: i === 0 ? "Key saved" : "you@example.com",
}));

function KeysDemo({ start, item }: { start: SettingsSection; item?: string }) {
  const [section, setSection] = useState<SettingsSection | string>(start);
  return (
    <SettingsModal
      section={section} onSection={setSection} onClose={noop} values={VALUES} onChange={noop} onOpenLanguage={noop}
      terminalCall={async (m: string, p: unknown) => ({ available: true, on: m === "cli.path.set" ? (p as { on: boolean }).on : false, say: "New terminal windows see the change; windows already open don't." })}
      keys={KEY_ROWS} onKeySave={said} onKeySignIn={said} onKeyRemove={said} onOpenSetup={noop} onOpenFile={noop} onDeleteAccount={noop} onEraseEverything={noop}
      {...(item !== undefined ? { item } : {})}
    />
  );
}

export const keysStories: Story[] = [
  { id: "settings/account", title: "Settings: Account", notes: "Titles and controls only (\"Use moss in the terminal\" through the host's call, Delete account, Erase everything): every explanation, the engine's terminal line among them, is behind the question mark beside its title.", width: 1060, height: 820, render: () => <KeysDemo start="account" /> },
  { id: "settings/keys", title: "Settings: Keys and sign-ins", notes: "The connected providers first; the rest behind Add a provider, never a wall of empty fields.", width: 1060, height: 820, render: () => <KeysDemo start="keys" /> },
  { id: "settings/keys-add", title: "Settings: Add a provider", notes: "Add a provider opens a search and the first twelve; a link that names a provider opens it here.", width: 1060, height: 820, render: () => <KeysDemo start="keys" item="moss/model-mistral#0" /> },
];
