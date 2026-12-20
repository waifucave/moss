// Fixture page for the two real setup guides. Every RPC stays in this document.
// No credentials, account names, pairing values or live provider URLs in these pictures.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { fakeCore, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { translate } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { faceMotion } from "@waifucave/moss-plugin-sdk/ui/faces";
import { shardMotion } from "@waifucave/moss-plugin-sdk/ui/shards";
import { SetupGuide, type SetupStep } from "../../../../../apps/moss/src/window/setup/SetupGuide";
import type { MossBridge, ProviderRow, SetupRow } from "../../../../../apps/moss/src/shared/view";
import { showWelcome } from "../../../../../apps/desktop/src/core/pages";
import { CORE_STRINGS_EN } from "../../../../../apps/desktop/src/main/ui/core-strings";
import { SettingsModal } from "../../settings/client/SettingsModal";
import { VALUES } from "../../settings/gallery/fixtures";
import { NewSession } from "../client/NewSession";

const params = new URLSearchParams(location.search);
const step = params.get("step") ?? "welcome";
const stage = step === "more" ? "providers" : step === "models" || step === "advanced" ? "model" : step;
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
const setup: SetupRow = fresh ? { ready: false, dismissed: false, providers: [], missing: ["provider","model"] } : {
  ready: true, dismissed: false, providers: ["local"], missing: [], local: { local: 1 },
  default: { model: model.id, source: "chosen", effort: "medium" },
};
const sandbox = { kind: "missing", supported: step === "sandbox", say: "Windows needs permission to set up the protected area.", button: "Set up", working: false };
const relay = { mode: "n0" };

async function preview() {
  if (!code) {
    window.moss = {
      setup: async () => setup, setupProviders: async () => providers,
      settings: async () => ({ computers: [{ self: true, name: "Studio", level: "ask-risky" }], devices: [] }),
      models: async () => models.map(m => ({ ...m, title: m.name, ready: true })), sandbox: async () => sandbox, relay: async () => relay,
    } as unknown as MossBridge;
    flushSync(() => createRoot(host).render(<SetupGuide botId="alpha" botName="MOSS" firstRun setup={setup}
      initialStep={isolated ? "providers" : stage as SetupStep} onClose={noop} onDone={noop} />));
    return;
  }
  if (step === "project" || step === "join") {
    const core = fakeCore({
      "agent.backends": () => ({ backends: [{ id: "moss-code", name: "Built-in agent", computers: [{ computer: "Studio", installed: true }] }] }),
      "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }] }),
      "agent.recent": () => ({}), "agent.options": () => ({ known: true, models: [model], default: { model: model.id } }),
    });
    createRoot(host).render(<TestLayer runtime={runtimeWith({ core: () => core })}><div className="cl-window__dialog">
      {step === "project" ? <section className="cl-first-project"><button className="cl-new-session__button">Skip</button>
        <NewSession layout="panel" firstProject onStarted={noop} /></section> :
        <SettingsModal section="devices" item="setup-join" values={VALUES} onSection={noop} onClose={noop} onChange={noop}
          onOpenLanguage={noop} onPairJoin={noop} onOpenSetup={noop} />}
    </div></TestLayer>);
    return;
  }
  host.id = "moss-page";
  const values: Record<string, unknown> = {
    "welcome.setup": { ...setup, shared: step === "inherit", paired: 1 },
    "welcome.providers": { providers: providers.map(p => ({ ...p, id: p.pluginId })) },
    "welcome.level": { level: "ask-risky" }, "welcome.sandbox": sandbox, "welcome.relay": relay,
    "welcome.models": { models }, "welcome.shard": "session-5",
    "welcome.step": step === "shard" ? "done" : isolated ? "providers" : stage,
  };
  await showWelcome(host, (key, vars) => translate({ lang: "en", strings: CORE_STRINGS_EN }, "moss.core." + key, vars),
    async name => values[name], noop, undefined, true, noop);
  if (step === "sign" || step === "key") host.querySelector<HTMLButtonElement>("[data-moss-welcome=begin]")!.click();
  if (step === "relay") host.querySelector<HTMLButtonElement>("[data-moss-welcome=relay]")!.click();
}

void preview().then(() => {
  const selector = step === "project" ? ".cl-new-session__agent" : step === "join" ? "input[type=password]" :
    step === "shard" ? "[aria-label='Shard creator']" : step === "face" ? "button[data-material=glow]" :
    stage === "model" ? "[data-setup-model-picker]" : step === "key" ? "input[type=password]" :
    step === "level" ? ".day-choice:not(:disabled)" : step === "devices" ? "[data-pair-begin]" :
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
