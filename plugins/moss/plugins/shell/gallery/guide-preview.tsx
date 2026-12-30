// Fixture page for the two real setup guides. Every RPC stays in this document.
// No credentials, account names, pairing values or live provider URLs in these pictures.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { OverWaitsLine } from "@waifucave/moss-plugin-sdk/ui";
import { translate } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { faceMotion } from "@waifucave/moss-plugin-sdk/ui/faces";
import { shardMotion } from "@waifucave/moss-plugin-sdk/ui/shards";
import { SettingsPage } from "../../../../../apps/moss/src/window/settings/SettingsPage";
import { SetupGuide, type SetupStep } from "../../../../../apps/moss/src/window/setup/SetupGuide";
import type { MossBridge, ProviderRow, SetupRow } from "../../../../../apps/moss/src/shared/view";
import { mountNotices } from "../../../../../apps/desktop/src/core/notices";
import { showWelcome } from "../../../../../apps/desktop/src/core/pages";
import { CORE_STRINGS_EN } from "../../../../../apps/desktop/src/main/ui/core-strings";
import { SettingsModal } from "../../settings/client/SettingsModal";
import { VALUES } from "../../settings/gallery/fixtures";

const params = new URLSearchParams(location.search);
const step = params.get("step") ?? "welcome";
const stage = step === "more" ? "providers" : step === "models" || step === "advanced" || step === "claude" ? "model" : step;
const code = location.pathname.endsWith("guide-code.html");
const theme = params.get("theme") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
document.documentElement.dataset.theme = theme;
faceMotion.calm = shardMotion.calm = true;
const noop = () => {};
const host = document.getElementById("guide")!;
const model = { id: "local/field", name: "Field", provider: "local", providerName: "Local", defaultEffort: "medium", efforts: ["low", "medium", "high"] };
const rows: Record<string, ProviderRow> = {
  sign: { pluginId: "moss/model-codex-oauth", name: "Codex (OAuth)", auth: [{ index: 0, method: "oauth-pkce", state: "signed-out" }], terms: { text: "Your provider receives your prompts. Your plan’s terms and limits apply." } },
  key: { pluginId: "moss/model-anthropic", name: "Anthropic", auth: [{ index: 0, method: "api-key", state: "signed-out" }] },
  go: { pluginId: "moss/model-opencode-go", name: "OpenCode Go", auth: [{ index: 0, method: "api-key", state: "signed-out" }] },
  local: { pluginId: "local", name: "Local", providers: ["local"], auth: [], local: { running: true, models: 1 } },
};
const isolated = rows[step];
const providers = isolated ? [isolated] : Object.values(rows);
const fresh = ["welcome", "sign", "key"].includes(step);
const models = [model, { ...model, id: "local/quick", name: "Quick" }, { ...model, id: "studio/large", name: "Large", provider: "studio", providerName: "Studio" }];
// The site's picture of the second step: Anthropic added, its default chosen.
const claude = { id: "anthropic/claude-opus-5-6", name: "Claude Opus 5.6", provider: "Anthropic", providerName: "Anthropic", defaultEffort: "medium", efforts: ["low", "medium", "high", "xhigh", "max"] };
if (step === "claude") models.splice(0, models.length, claude);
const setup: SetupRow = step === "claude" ? { ready: true, dismissed: false, providers: ["anthropic"], missing: [], default: { model: claude.id, source: "chosen", effort: "medium" } } : fresh ? { ready: false, dismissed: false, providers: [], missing: ["provider","model"] } : {
  ready: true, dismissed: false, providers: ["local"], missing: [], local: { local: 1 },
  default: { model: model.id, source: "chosen", effort: "medium" },
};
async function preview() {
  if (!code && (step === "settings" || step === "waits")) {
    window.moss = {
      settings: async () => ({ account: "waiting", signIns: [], computers: [], devices: [] }),
      menuPreferences: async () => ({ enabled: true }),
      appearance: async () => ({ theme }),
    } as unknown as MossBridge;
    createRoot(host).render(<SettingsPage bots={[]} section="appearance" waits={step === "waits" ? <OverWaitsLine who="Juniper" more={0} go={noop} /> : undefined} />);
    return;
  }
  if (!code) {
    window.moss = {
      setup: async () => setup, setupProviders: async () => providers,
      models: async () => models.map(m => ({ ...m, title: m.name, ready: true })),
    } as unknown as MossBridge;
    flushSync(() => createRoot(host).render(<SetupGuide botId="alpha" botName="MOSS" setup={setup}
      initialStep={isolated ? "providers" : stage as SetupStep} onClose={noop} onDone={noop} />));
    return;
  }
  if (step === "join") {
    createRoot(host).render(<div className="cl-window__dialog">
      <SettingsModal section="devices" item="setup-join" values={VALUES} onSection={noop} onClose={noop} onChange={noop}
        onOpenLanguage={noop} onPairJoin={noop} onOpenSetup={noop} />
    </div>);
    return;
  }
  // The bell of the app's own frame with its list open: what waits for the person over the engine's notices.
  if (step === "bell") {
    host.id = "moss-notices";
    host.setAttribute("data-floating", "");
    const now = Date.now(), minutes = (n: number) => now - n * 60_000, night = new Date(now).setHours(3, 10, 0, 0);
    const answer = {
      waiting: [
        { id: "s_run", open: "s_run", title: "Nightly dependency check", since: night, routine: true },
        { id: "s_shop", open: "s_shop", title: "Shop page", since: minutes(24) },
        { id: "s_table", open: "s_side", title: "Oak table drawings", since: minutes(6), side: true },
      ],
      notices: [
        { id: "n-2", text: "This reply couldn't be spoken. The voice service needs a working key or sign-in. Check Voice in Settings.", at: minutes(3), count: 1, seen: false },
        { id: "n-1", text: "Two relays are on. Turn one off in Settings.", at: minutes(90), count: 1, seen: true },
      ],
    };
    await mountNotices(host, (key, vars) => translate({ lang: "en", strings: CORE_STRINGS_EN }, "moss.core." + key, vars), (async (name: string) => (name === "notices.list" ? answer : {})) as never).refresh();
    host.querySelector<HTMLButtonElement>("[data-notices-row]")!.click();
    return;
  }
  host.id = "moss-page";
  const values: Record<string, unknown> = {
    "welcome.setup": setup,
    "welcome.providers": { providers: providers.map(p => ({ ...p, id: p.pluginId })) },
    "welcome.models": { models }, "welcome.shard": "session-5",
    "welcome.step": isolated ? "providers" : stage,
  };
  await showWelcome(host, (key, vars) => translate({ lang: "en", strings: CORE_STRINGS_EN }, "moss.core." + key, vars),
    async name => values[name], noop, undefined, true, noop);
  if (step === "sign" || step === "key") host.querySelector<HTMLButtonElement>("[data-moss-welcome=begin]")!.click();
}

void preview().then(() => {
  const selector = step === "bell" ? "[data-waiting-open]" : step === "waits" ? "[data-over-waits]" : step === "settings" ? "[data-section=menu-bar]" : step === "join" ? "input[type=password]" :
    step === "shard" ? "[aria-label='Shard creator']" : step === "face" ? "button[data-material=glow]" :
    stage === "model" ? "[data-setup-model-picker]" : step === "key" ? "input[type=password]" :
    step === "more" ? "[data-more-providers]" : isolated || step === "providers" ? "[data-setup-provider],[data-moss-provider]" : "h1";
  function ready() {
    if (!host.querySelector(selector)) { requestAnimationFrame(ready); return; }
    const action = step === "more" ? "[data-more-providers]" : step === "advanced" ? "[data-advanced]" : step === "models" ? "[data-setup-model-picker]" : undefined;
    if (action) flushSync(() => host.querySelector<HTMLButtonElement>(action)!.click());
    if (step === "face") {
      for (const selector of ["[data-shape=drop]", "[data-color=gold]", "button[data-material=glow]"]) {
        flushSync(() => host.querySelector<HTMLButtonElement>(selector)!.click());
      }
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (host.querySelector<HTMLInputElement>("input[type=password]")?.value) throw new Error("Nonempty private field in guide fixture");
      host.inert = true;
      document.body.dataset.ready = step;
    }));
  }
  ready();
});
