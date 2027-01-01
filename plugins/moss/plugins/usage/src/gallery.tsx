// The usage plugin in every state, for lane G's gallery (rendered to PNGs in CI, never on a desk): the Usage section of
// Settings in light and dark. Sample data at a fixed "now".

import type { ReactElement, ReactNode } from "react";
import { memoryUsage } from "./fake";
import { LAST_KNOWN, NOW, SAMPLE_PLANS, SAMPLE_SPEEDS, sampleRows } from "./fixtures";
import type { PlanReading, UsageRow } from "./model/usage";
import { UsageView } from "./ui/UsageView";

export interface UsageStory {
  id: string;
  title: string;
  width: number;
  height: number;
  theme?: string;
  render: () => ReactNode;
  ready?: () => Promise<void>;
}

const CLOUD = { source: "moss-cloud", computer: "Studio", plan: "Free", readAt: NOW - 60_000 };
const CLOUD_PLANS: PlanReading[] = [
  { ...CLOUD, window: "other@1440", usedPercent: 62, resetsAt: NOW + 8.5 * 3_600_000, note: "Today’s share is smaller because many people use MOSS Cloud." },
  { ...CLOUD, window: "other:everyone, this month", usedPercent: 81, resetsAt: NOW + 9 * 86_400_000 },
];
/** A week on MOSS Cloud alone: it costs the person nothing. */
const CLOUD_ROWS: UsageRow[] = [6, 5, 3, 2, 1, 0].map((days) => ({
  id: `cloud-${days}`, computer: "Studio", source: "moss", provider: "moss-cloud", model: "moss-cloud/claude-haiku-5-5", bot: "alpha",
  at: NOW - days * 86_400_000 - 3_600_000, inputTokens: 24_000 + days * 3_000, outputTokens: 2_600 + days * 300, costUsd: 0,
}));
/** A provider that says itself what a turn cost, one whose turns are reckoned, a model that gave both, and MOSS Cloud. */
const PARTLY_ROWS: UsageRow[] = [
  ...CLOUD_ROWS,
  ...[5, 3, 2, 0].flatMap((days): UsageRow[] => {
    const row = { computer: "Studio", source: "moss" as const, bot: "alpha", at: NOW - days * 86_400_000 - 7_200_000, inputTokens: 90_000 + days * 9_000, outputTokens: 7_000 };
    return [
      { ...row, id: `reported-${days}`, provider: "openrouter", model: "openrouter/sample-large", costUsd: 0.42, reportedUsd: 0.42 },
      { ...row, id: `reckoned-${days}`, provider: "openai", model: "openai/sample", at: row.at - 86_400_000, costUsd: 0.31 },
      { ...row, id: `both-${days}`, provider: "openrouter", model: "openrouter/sample-small", costUsd: 0.12, reportedUsd: 0.05 },
    ];
  }),
];
/** A sign-in with a plan beside a key that is billed by use. */
const PLAN_ROWS: UsageRow[] = PARTLY_ROWS.filter((r) => r.id.startsWith("reckoned")).flatMap((r): UsageRow[] => [r, { ...r, id: `plan-${r.id}`, provider: "codex-oauth", model: "codex-oauth/sample", bot: "beta", costUsd: undefined, inPlan: true }]);
const ROWS = sampleRows();
const now = () => NOW;
/** The reads are promises: a few frames for them to answer and the view to draw. */
const loaded = () => new Promise<void>((resolve) => setTimeout(resolve, 150));

function SettingsPage({ children }: { children: ReactNode }): ReactElement {
  return (
    <div style={{ boxSizing: "border-box", width: "100%", height: "100%", padding: 24, background: "var(--moss-color-surface, #FFFFFF)", overflow: "hidden" }}>
      <h3 style={{ margin: "0 0 12px", font: "400 15px var(--moss-font-sans, system-ui, sans-serif)", color: "var(--moss-color-text, #1C1B22)" }}>Usage</h3>
      {children}
    </div>
  );
}

export const USAGE_STORIES: UsageStory[] = [
  ...["light", "dark"].map((look) => ({
    id: "usage/fade-model-" + look,
    title: "Long model names stay inside the first column",
    width: 720, height: 760, theme: "base-" + look, ready: loaded,
    render: () => <SettingsPage>
      <UsageView api={memoryUsage(CLOUD_ROWS.map((r) => ({ ...r, model: "Sample model with a long description of its context window and capabilities" })), [])} now={now} by="model" />
    </SettingsPage>,
  })),
  {
    id: "usage/settings-week-light",
    title: "Settings → Usage: 7 days by source, cost, light; a day under the pointer",
    width: 720,
    height: 760,
    theme: "base-light",
    ready: loaded,
    render: () => (
      <SettingsPage>
        <UsageView api={memoryUsage(ROWS, SAMPLE_PLANS)} now={now} hoveredDay={5} />
      </SettingsPage>
    ),
  },
  {
    id: "usage/settings-month-models-dark",
    title: "Settings → Usage: 30 days by model, tokens, dark",
    width: 720,
    height: 820,
    theme: "base-dark",
    ready: loaded,
    render: () => (
      <SettingsPage>
        <UsageView api={memoryUsage(ROWS, SAMPLE_PLANS, {}, SAMPLE_SPEEDS)} now={now} range="month" metric="tokens" by="model" />
      </SettingsPage>
    ),
  },
  {
    id: "usage/settings-bots-light",
    title: "Settings → Usage: 30 days by bot, cost (a row with no bot is the user's own apps)",
    width: 720,
    height: 700,
    theme: "base-light",
    ready: loaded,
    render: () => (
      <SettingsPage>
        <UsageView api={memoryUsage(ROWS, SAMPLE_PLANS)} now={now} range="month" by="bot" />
      </SettingsPage>
    ),
  },
  ...(["light", "dark"] as const).flatMap((look): UsageStory[] => [
    {
      id: `usage/settings-voice-${look}`,
      title: "Usage by bot and session, with priced and unpriced speech",
      width: 720, height: 610, theme: "base-" + look, ready: loaded,
      render: () => (
        <SettingsPage>
          <UsageView api={memoryUsage([
            { ...CLOUD_ROWS[0]!, source: "moss", model: "Voice", provider: "plugin:example", at: NOW - 60_000, session: "b_alpha", bot: "alpha", inputTokens: 0, outputTokens: 0, costUsd: 0.12 },
            { id: "voice2", source: "moss", computer: "Studio", model: "Voice", provider: "plugin:example", at: NOW - 120_000, session: "b_beta", bot: "beta", inputTokens: 0, outputTokens: 0 },
          ])} now={now} by={look === "light" ? "bot" : "session"} />
        </SettingsPage>
      ),
    },
    {
      id: `usage/settings-partly-estimated-${look}`,
      title: `Settings → Usage, ${look}: an amount the provider reported beside ones reckoned from a price list`,
      width: 720, height: 700, theme: "base-" + look, ready: loaded,
      render: () => (
        <SettingsPage>
          <UsageView api={memoryUsage(PARTLY_ROWS)} now={now} by="model" hoveredDay={5} />
        </SettingsPage>
      ),
    },
    {
      id: `usage/settings-in-plan-${look}`,
      title: `Settings → Usage, ${look}: ${look === "light" ? "a plan beside a key billed by use" : "a plan alone"}`,
      width: 720, height: 640, theme: "base-" + look, ready: loaded,
      render: () => (
        <SettingsPage>
          <UsageView api={memoryUsage(look === "light" ? PLAN_ROWS : PLAN_ROWS.filter((r) => r.inPlan))} now={now} by="model" />
        </SettingsPage>
      ),
    },
    {
      id: `usage/settings-moss-cloud-${look}`,
      title: `Settings → Usage: MOSS Cloud alone, ${look}: what the person has today, then everybody's month for whoever runs it`,
      width: 720,
      height: 760,
      theme: `base-${look}`,
      ready: loaded,
      render: () => (
        <SettingsPage>
          <UsageView api={memoryUsage(CLOUD_ROWS, CLOUD_PLANS)} now={now} />
        </SettingsPage>
      ),
    },
    {
      id: `usage/settings-last-known-${look}`,
      title: `Settings → Usage, ${look}: a week as last read, a window that is over as it was, an app never read`,
      width: 720,
      height: 820,
      theme: `base-${look}`,
      ready: loaded,
      render: () => (
        <SettingsPage>
          <UsageView api={memoryUsage(ROWS, LAST_KNOWN.readings, LAST_KNOWN)} now={now} timeZone="UTC" />
        </SettingsPage>
      ),
    },
    {
      id: `usage/settings-empty-${look}`,
      title: `Settings → Usage: nothing used yet, no plans, ${look}`,
      width: 720,
      height: 260,
      theme: `base-${look}`,
      ready: loaded,
      render: () => (
        <SettingsPage>
          <UsageView api={memoryUsage()} now={now} />
        </SettingsPage>
      ),
    },
  ]),
];
