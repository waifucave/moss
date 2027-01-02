// The thread a session's project keys are worked out on (`project-keys.ts`): the agent SDK's own `compatibilityKeys` and
// MOSS's `repoRootFor` and `gitRootFor`'s git top, whose repository questions (git, or the files git reads) can wait on the disk for seconds. Off the
// engine's main thread, so its loop keeps turning meanwhile. One question per Worker: the engine starts a fresh one for
// each, so nothing is kept between starts. It says `ready` once loaded, so the engine tells a Worker that never loaded
// (a build fault) from one that started and then failed. A plugin process's sandbox profile is worked out on a thread of this kind too, which is asked for
// more than one (`registry/plugin-fence-thread.ts`).
import { existsSync, readFileSync } from "node:fs";
import type { AgentRecordFile } from "../agents/transcript";
import type { DaemonAgentRecord } from "../agents/records";
import { compatibilityKeys } from "@waifucave/clover-agent-sdk/project-keys";
import { repoRootFor } from "../agent/memory-dir";
import { GitSlow } from "../platform/git-ask";
import { askGitTop } from "./git-top";
import type { ProfileAnswer, ProfileAsked } from "../registry/plugin-fence-thread";

// One-shot preparation of a fresh member, through the same compiled session-start worker.
// It never gets a live bridge, credentials, or the user's prompt.
export interface MemberFiles {
  home: string;
  daemon: DaemonAgentRecord;
  record: AgentRecordFile;
  meta: unknown;
  /** Asked before of a thread that never answered: what it had finished is as good. */
  again?: true;
}

export interface ProjectRecovery { finished: boolean; message?: string; readOnly?: true }
export interface ProjectKeysAnswer {
  recovery?: ProjectRecovery;
  prepared?: true;
  ok: boolean;
  keys?: { transcriptProjectKey: string; memoryProjectKey: string; tempProjectKey: string; mossMemoryRoot: string; gitTop: string | null };
  error?: string;
  /** Git gave no answer in time (`GitSlow`). */
  slow?: true;
}

declare const self: { onmessage: ((e: { data: { cwd: string } | MemberFiles | { note: string } | ProfileAsked }) => void) | null; postMessage(m: unknown): void };

/** A plugin process's sandbox profile, from what the engine knew when it asked. */
async function profileOf(asked: ProfileAsked): Promise<ProfileAnswer> {
  try {
    const [{ pluginFenceProfile }, { liveMounts }] = await Promise.all([import("../registry/plugin-fence"), import("../fence/live-mounts")]);
    for (const k of Object.keys(process.env)) if (!(k in asked.env)) delete process.env[k];
    Object.assign(process.env, asked.env);
    for (const p of liveMounts.points()) if (!asked.live.includes(p)) liveMounts.remove(p);
    for (const point of asked.live) liveMounts.add({ point, computer: "", session: "" });
    return { profile: asked.profile, text: pluginFenceProfile(asked.fence) };
  } catch (err) {
    return { profile: asked.profile, error: err instanceof Error ? err.message : String(err) };
  }
}

self.onmessage = async (e) => {
  if ("profile" in e.data) { self.postMessage(await profileOf(e.data)); return; }
  try {
    if ("note" in e.data) {
      const { recoverProjectFile } = await import("../sessions/atomic-file");
      self.postMessage({ ok: true, recovery: recoverProjectFile(e.data.note) } satisfies ProjectKeysAnswer);
      return;
    }
    if ("daemon" in e.data) {
      // Only a new project member needs the record writers and the protocol schemas.
      const [{ AgentTranscript }, { writeAgentRecord }, { writeJsonAtomic }, { sessionMetaPath, sessionLogPath }] = await Promise.all([
        import("../agents/transcript"), import("../agents/records"), import("../sessions/atomic-file"), import("../sessions/ids"),
      ]);
      const { home, daemon, record, meta, again } = e.data;
      const id = daemon.sessionId;
      const path = sessionMetaPath(home, undefined, id);
      // (The record of the session is written last, whole or not at all.)
      if (again === true && existsSync(path) && JSON.stringify(JSON.parse(readFileSync(path, "utf8"))) === JSON.stringify(meta)) {
        self.postMessage({ ok: true, prepared: true } satisfies ProjectKeysAnswer);
        return;
      }
      if (existsSync(path) || existsSync(sessionLogPath(home, undefined, id))) throw new Error("Member session already exists.");
      const transcript = new AgentTranscript(home, id);
      writeAgentRecord(home, daemon);
      transcript.writeRecord(record);
      writeJsonAtomic(path, meta);
      self.postMessage({ ok: true, prepared: true } satisfies ProjectKeysAnswer);
      return;
    }
    const k = compatibilityKeys(e.data.cwd);
    const answer: ProjectKeysAnswer = { ok: true, keys: { transcriptProjectKey: k.transcriptProjectKey, memoryProjectKey: k.memoryProjectKey, tempProjectKey: k.tempProjectKey, mossMemoryRoot: repoRootFor(e.data.cwd), gitTop: askGitTop(e.data.cwd) } };
    self.postMessage(answer);
  } catch (err) {
    self.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err), ...(err instanceof GitSlow ? { slow: true as const } : {}) } satisfies ProjectKeysAnswer);
  }
};
self.postMessage({ ready: true });
