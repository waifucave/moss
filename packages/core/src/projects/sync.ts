// The person's projects across their environments: one signed record stream of its own (prefix `projects:`, state file
// `sync/project-records.json`), one record per project, whose id is its main session's. Signing, the later write on the shared
// clock winning and the catch-up on link-up are the record stream's (`sync/record-stream.ts`). An environment whose MOSS doesn't
// know the stream answers its heads with nothing: the others on the link are untouched.
import { ProjectRecord, SessionId } from "@waifucave/moss-protocol";
import { RecordStream, type RecordSource, type RecordStreamOptions } from "../sync/record-stream";
import type { ProjectStore } from "./store";

/** A record is at most its instructions, goal and folders, each letter up to four bytes and every quote escaped. */
export const PROJECT_RECORD_LIMITS = { records: 8_192, valueBytes: 192 * 1024 } as const;

type Store = Pick<ProjectStore, "list" | "read" | "put" | "watch">;

export function projectRecordSource(store: Pick<Store, "list" | "read" | "put">): RecordSource<ProjectRecord> {
  return {
    list: () => store.list(),
    read: (id) => store.read(id),
    apply(id, value) {
      const r = value === undefined ? undefined : ProjectRecord.safeParse(value);
      if (r !== undefined && !r.success) return;
      store.put(id, r?.data);
    },
    encode: (value) => JSON.stringify(ProjectRecord.parse(value)),
    decode(text) {
      try { const r = ProjectRecord.safeParse(JSON.parse(text)); return r.success ? r.data : undefined; } catch { return undefined; }
    },
    accepts: (id) => SessionId.safeParse(id).success,
  };
}

export interface ProjectSync { stream: RecordStream<ProjectRecord>; stop(): void }

export async function startProjectSync(d: { store: Store; stream: Omit<RecordStreamOptions<ProjectRecord>, "source" | "prefix" | "fileName"> }): Promise<ProjectSync> {
  const stream = await RecordStream.start<ProjectRecord>({
    ...d.stream, prefix: "projects:", fileName: "project-records", limits: { ...PROJECT_RECORD_LIMITS, ...d.stream.limits }, source: projectRecordSource(d.store),
  });
  const off = d.store.watch((id) => void stream.changed(id));
  return { stream, stop() { off(); stream.close(); } };
}
