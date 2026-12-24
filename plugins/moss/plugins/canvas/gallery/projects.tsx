// The Projects page over sample data (invented names): pinned and other projects, one that needs the person, one working, one on another
// environment, one whose environment is off, and a finished one. Nothing here starts or changes anything.
import type { ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import { useState } from "react";
import { ProjectsPage } from "../client/ProjectsPage";
import { projectSource } from "../client/project-source";
import { startSource } from "../client/start";
import { SAMPLE_DOOR } from "./new-session";

export const NOW = Date.UTC(2026, 11, 23, 15, 0);
const MIN = 60_000, HOUR = 60 * MIN;
const sample = (id: string, name: string, icon: string, colour: ProjectView["colour"], ago: number, more: Partial<ProjectView> = {}): ProjectView => ({
  id, name, icon, ...(colour !== undefined ? { colour } : {}), computer: "Studio", root: `home/Studio/code/${name.toLowerCase().replaceAll(" ", "-")}`, backend: "moss-code", createdAt: NOW - 200 * HOUR, updatedAt: NOW - ago, here: true,
  state: { sessions: 3, working: 0, needsYou: 0, lastAt: NOW - ago }, ...more,
});
export const SAMPLE_PROJECTS: readonly ProjectView[] = [
  sample("store", "Storefront", "rocket", "green", 2 * MIN, { pinned: true, goal: "A calmer checkout that people finish on a phone", folders: ["home/Laptop/code/photos"], instructions: "Keep every change small enough to read in one sitting.", state: { sessions: 4, working: 2, needsYou: 1, lastAt: NOW - 2 * MIN } }),
  sample("garden", "Garden planner", "leaf", "teal", 50 * MIN, { pinned: true, goal: "Plans that follow the weather", state: { sessions: 2, working: 1, needsYou: 0, lastAt: NOW - 50 * MIN } }),
  sample("photos", "Photo sorter", "camera", "purple", 3 * HOUR, { computer: "Laptop", goal: "Find the best of a day's pictures" }),
  sample("notes", "Meeting notes", "book", "orange", 26 * HOUR, { state: { sessions: 0, working: 0, needsYou: 0, lastAt: NOW - 26 * HOUR } }),
  sample("radio", "Radio archive", "music", "pink", 70 * HOUR, { computer: "Workshop PC", goal: "Old tapes, named and searchable", offline: true, state: undefined }),
  sample("recipes", "Recipes", "heart", "red", 300 * HOUR, { finishedAt: NOW - 300 * HOUR }),
];

export type ProjectsAt = "page" | "menu" | "none" | "new" | "edit";
export function ProjectsSample({ at }: { at: ProjectsAt }) {
  const [source] = useState(() => startSource(SAMPLE_DOOR));
  const [calls] = useState(() => projectSource(async () => ({})));
  return <ProjectsPage projects={at === "none" ? [] : SAMPLE_PROJECTS} source={source} calls={calls} now={NOW} here="Studio" onDialog={() => undefined} onOpen={() => undefined}
    dialog={at === "new" ? {} : at === "edit" ? { edit: "store" } : undefined} initial={at === "menu" ? { menu: "garden" } : at === "edit" ? { choosing: true } : {}} />;
}
