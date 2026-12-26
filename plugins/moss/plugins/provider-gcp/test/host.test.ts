// The provider's host half against a fake Compute Engine API: the core's keyed fetch adds the token, every change
// goes through, instances get no service account, and nothing touches the network.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { GCP_SECRET, provider, type ProviderContext } from "../host/index";
import { FakeCompute } from "./fake-compute";

const KEY = "test-token-not-a-secret";
const root = join(import.meta.dir, "..");
const USER_DATA = "#cloud-config\nhostname: \"cloud1\"\n";
const LABEL = "computer-cloud1";
const Z = "europe-west4-a";

function context(c: FakeCompute, project: string | undefined = "my-moss-123", seen: { auth?: string | false }[] = []): ProviderContext {
  return {
    api: {
      net: {
        page: () => Promise.reject(new Error("no browser in this test")),
        socket: () => Promise.reject(new Error("no socket in this test")),
        fetch: (url, init = {}, opts = {}) => {
          seen.push(opts);
          const headers = new Headers(init.headers);
          if (opts.auth === GCP_SECRET) headers.set("authorization", `Bearer ${KEY}`);
          return c.fetch(url, { ...init, headers });
        },
      },
      settings: { get: async <T>(key: string) => (key === "project" ? (project as T | undefined) : undefined) },
    },
  };
}

describe("moss.json", () => {
  test("is valid for lane B's validator, as a bundled child of moss", () => {
    const report = validateManifest(readFileSync(join(root, "moss.json"), "utf8"), { parent: { id: "moss", namespace: "moss" }, bundled: true, folderName: "provider-gcp" });
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe("the computerProviders handler", () => {
  test("creates an instance from Ubuntu with the core's cloud-init and no service account", async () => {
    const c = new FakeCompute(KEY, "my-moss-123");
    const seen: { auth?: string | false }[] = [];
    const made = await provider.create({ name: "Cloud1", size: "e2-small", region: Z, userData: USER_DATA, label: LABEL }, context(c, "my-moss-123", seen));
    const id = c.instances.get("cloud1")!.id;
    expect(made).toEqual({ serverId: id, address: "192.0.2.10" });
    const body = c.instances.get("cloud1")!.body;
    expect(body.serviceAccounts).toEqual([]);
    expect(body.metadata).toEqual({ items: [{ key: "user-data", value: USER_DATA }] });
    expect(body.labels).toEqual({ "moss-computer": LABEL });
    expect(c.instances.get("cloud1")!.machineType).toBe("zones/europe-west4-a/machineTypes/e2-small");
    expect(seen.every((o) => o.auth === GCP_SECRET)).toBe(true);
    expect(await provider.status({ serverId: id, label: LABEL, region: Z }, context(c))).toEqual({ state: "running", address: "192.0.2.10" });
    expect(await provider.list({}, context(c))).toEqual([{ serverId: id, label: LABEL, region: Z, size: "e2-small", state: "running", address: "192.0.2.10" }]);
  });

  test("a read that fails after an accepted create is tried again, and an instance the person approved is never deleted on a guess", async () => {
    const quick = (c: FakeCompute) => ({ ...context(c), sleep: async () => {} });
    // A transient failure of the first reads: retried, and the create succeeds.
    const a = new FakeCompute(KEY, "my-moss-123");
    a.failNextGets = 2;
    expect((await provider.create({ name: "Cloud1", size: "e2-small", region: Z, userData: USER_DATA, label: LABEL }, quick(a))).serverId).toBe(a.instances.get("cloud1")!.id);
    expect(a.instances.size).toBe(1);
    // The reads keep failing: the create is unknown, not failed, so the instance stays (the core finds it by its label).
    const b = new FakeCompute(KEY, "my-moss-123");
    b.failNextGets = 99;
    const err = (await provider.create({ name: "Cloud1", size: "e2-small", region: Z, userData: USER_DATA, label: LABEL }, quick(b)).catch((e: Error) => e)) as Error;
    expect(err.message).toContain("looks for it again by its label");
    expect(b.instances.size).toBe(1);
    expect(b.requests.some((r) => r.startsWith("DELETE"))).toBe(false);
    // The operation itself finished with an error: that is a known failure, and what it made is removed again.
    const c = new FakeCompute(KEY, "my-moss-123");
    c.failNextInsert = "QUOTA_EXCEEDED";
    await provider.create({ name: "Cloud1", size: "e2-small", region: Z, userData: USER_DATA, label: LABEL }, quick(c)).catch(() => undefined);
    expect(c.instances.size).toBe(0);
  });

  test("resizes by stopping, setting the machine type and starting; deletes; a gone instance says so", async () => {
    const c = new FakeCompute(KEY, "my-moss-123");
    const ctx = context(c);
    const { serverId } = await provider.create({ name: "Cloud1", size: "e2-small", region: Z, userData: USER_DATA, label: LABEL }, ctx);
    await provider.resize({ serverId, label: LABEL, region: Z, size: "e2-medium" }, ctx);
    expect(c.instances.get("cloud1")).toMatchObject({ machineType: "zones/europe-west4-a/machineTypes/e2-medium", status: "RUNNING" });
    expect(c.requests.filter((r) => r.startsWith("POST") && r.includes("/instances/"))).toEqual([
      "POST /projects/my-moss-123/zones/europe-west4-a/instances/cloud1/stop",
      "POST /projects/my-moss-123/zones/europe-west4-a/instances/cloud1/setMachineType",
      "POST /projects/my-moss-123/zones/europe-west4-a/instances/cloud1/start",
    ]);
    await provider.delete({ serverId, label: LABEL, region: Z }, ctx);
    expect(await provider.status({ serverId, label: LABEL, region: Z }, ctx)).toEqual({ state: "gone" });
    await provider.delete({ serverId, label: LABEL, region: Z }, ctx);
  });

  test("no project set, a bad zone, or a refusal answer plainly, without the token", async () => {
    const c = new FakeCompute(KEY, "my-moss-123");
    expect(((await provider.create({ name: "Cloud1", size: "e2-small", region: "europe-west4-a", userData: USER_DATA, label: LABEL }, context(c, "")).catch((e: Error) => e)) as Error).message).toContain("set the project ID");
    expect(((await provider.create({ name: "Cloud1", size: "e2-small", region: "../x", userData: USER_DATA, label: LABEL }, context(c)).catch((e: Error) => e)) as Error).message).toContain("isn't a Compute Engine zone");
    const other = new FakeCompute("another-token", "my-moss-123");
    const err = (await provider.create({ name: "Cloud1", size: "e2-small", region: Z, userData: USER_DATA, label: LABEL }, context(other)).catch((e: Error) => e)) as Error;
    expect(err.message).toBe("Google Cloud: Request had invalid authentication credentials. (UNAUTHENTICATED)");
    expect(err.message).not.toContain(KEY);
  });

  test("acts only on the instance with that id and that label, never by its name; paired clears its user-data", async () => {
    const c = new FakeCompute(KEY, "my-moss-123");
    const ctx = context(c);
    const { serverId } = await provider.create({ name: "Cloud1", size: "e2-small", region: Z, userData: USER_DATA, label: LABEL }, ctx);
    const other = c.add({ name: "cloud2", zone: Z, labels: { "moss-computer": "computer-cloud2" } });
    const mine = c.add({ name: "hand-made", zone: Z });
    expect((await provider.list({}, ctx)).map((i) => i.label).sort()).toEqual([LABEL, "computer-cloud2"]);
    expect(await provider.list({ label: "computer-cloud2" }, ctx)).toMatchObject([{ serverId: other.id }]);
    for (const id of [other.id, mine.id]) {
      expect(((await provider.delete({ serverId: id, label: LABEL, region: Z }, ctx).catch((e: Error) => e)) as Error).message).toContain("isn't the MOSS environment");
      expect(((await provider.resize({ serverId: id, label: LABEL, region: Z, size: "e2-medium" }, ctx).catch((e: Error) => e)) as Error).message).toContain("isn't the MOSS environment");
    }
    expect(c.instances.has("cloud2") && c.instances.has("hand-made")).toBe(true);
    // A name where the id goes is refused.
    expect(((await provider.delete({ serverId: "cloud1", label: LABEL, region: Z }, ctx).catch((e: Error) => e)) as Error).message).toContain("isn't an instance id");
    await provider.paired({ serverId, label: LABEL, region: Z }, ctx);
    expect(c.instances.get("cloud1")!.metadata.items).toEqual([]);
    expect(c.requests.some((r) => r.endsWith("/instances/cloud1/setMetadata"))).toBe(true);
  });
});
