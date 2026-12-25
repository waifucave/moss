/// <reference path="../../usage/src/env.d.ts" />
// Settings, the pages other plugins bring, inside MOSS Code's Settings as the person sees them there: Usage, Other apps and Avatar.
import type { PointEntry } from "@waifucave/moss-plugin-sdk";
import { fakeApi, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useState, type ReactNode } from "react";
import { FigureSettings } from "../../character/client/settings";
import { DelegationView } from "../../delegation/src/DelegationView";
import { SettingsModal } from "../../settings/client/SettingsModal";
import { VALUES } from "../../settings/gallery/fixtures";
import { memoryUsage } from "../../usage/src/fake";
import { NOW, SAMPLE_PLANS, sampleRows } from "../../usage/src/fixtures";
import { UsageView } from "../../usage/src/ui/UsageView";
import type { Story } from "./story";

const noop = () => undefined;

function Page({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <SettingsModal section={id} onSection={noop} onClose={noop} values={VALUES} onChange={noop} extraSections={[{ id, title, render: () => children }]} />;
}

function Avatar() {
  const [runtime] = useState(() => {
    const pack = (entryId: string, name: string, format: string): PointEntry => ({ pluginId: "figures", entryId, value: { id: entryId, name, file: `/_t/figures/${entryId}`, format } });
    const api = fakeApi({
      pluginId: "moss/character", settings: { followBots: true },
      points: { "moss.character.packs": [pack("fox", "Fox", "vrm"), pack("robot", "Robot", "vrm"), pack("paper", "Paper cat", "sprite")], "moss.character.formats": [{ pluginId: "moss/vrm", entryId: "vrm", value: { id: "vrm", format: "vrm", name: "3D", capabilities: [] } }] },
    } as never);
    return runtimeWith({ api: () => api });
  });
  return <TestLayer runtime={runtime}><FigureSettings /></TestLayer>;
}

const story = (id: string, title: string, notes: string, section: string, page: () => ReactNode, height = 820): Story =>
  ({ id: `settings/${id}`, title: `Settings: ${title}`, notes, width: 1060, height, render: () => <Page id={section} title={title}>{page()}</Page> });

export const settingsPages: Story[] = [
  story("page-usage", "Usage", "The usage plugin's page: a row for each choice, the chart, the table and the plans.", "moss/usage#settings",
    () => <UsageView api={memoryUsage(sampleRows(), SAMPLE_PLANS)} now={() => NOW} timeZone="UTC" range="month" metric="tokens" by="model" />),
  story("page-other-apps", "Other apps", "What another app is given is copied, not shown; its row says where it goes.", "moss/delegation#settings",
    () => <DelegationView command="/Users/sam/.moss/bin/daemon/moss-core" copy={noop} />),
  story("page-avatar", "Avatar", "The figures the packs bring, the person's own, and the two switches.", "moss/character#settings", () => <Avatar />),
];
