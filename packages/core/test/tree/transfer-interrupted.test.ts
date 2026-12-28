import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../../src/contracts/common";
import { T_DATA } from "../../src/tree/transfer";
import { Cluster, until } from "./cluster-support";

const user = { as: { kind: "user", client: "app" }, level: "automatic" } as const;
let cluster: Cluster;
afterEach(() => cluster?.close());

async function two() {
  cluster = new Cluster();
  const studio = await cluster.add("Studio"), laptop = await cluster.add("Laptop1");
  await studio.node.registry.setLevel("Studio", "automatic", { via: "terminal" });
  await laptop.node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
  await cluster.join();
  await until(() => studio.node.registry.get("Laptop1")?.level === "automatic" && laptop.node.registry.get("Studio")?.level === "automatic", 5000, "both environments");
  const link = await cluster.net.endpoint(laptop.device).connect(studio.device);
  return { studio, laptop, link };
}

test("a file edited in place between pieces never lands as a mixture of two versions", async () => {
  const { studio, laptop, link } = await two();
  const name = "draft 📝.bin", path = join(studio.home, name);
  const size = 600_000;
  writeFileSync(path, Buffer.alloc(size, 1));
  utimesSync(path, 1_700_000_000, 1_700_000_000);
  const open = link.openStream.bind(link);
  let edited = false;
  link.openStream = (...args) => {
    const stream = open(...args);
    if (args[0] === "tree.send") stream.onData((chunk) => {
      if (!edited && chunk[0] === T_DATA) {
        edited = true;
        writeFileSync(path, Buffer.alloc(size, 2));
      }
    });
    return stream;
  };
  await expect(laptop.node.tree.copy(`home/Studio/${name}`, `home/Laptop1/${name}`, user)).rejects.toThrow("changed");
  expect(edited).toBe(true);
  expect(readFileSync(path).equals(Buffer.alloc(size, 2))).toBe(true);
  expect(existsSync(join(laptop.home, name))).toBe(false);
  expect(readdirSync(laptop.home).some((n) => n.startsWith(".moss-receiving-"))).toBe(false);
});

test("a move of an empty folder reports when the source never confirmed removal", async () => {
  const { studio, laptop, link } = await two();
  mkdirSync(join(studio.home, "empty"));
  const request = link.request.bind(link);
  link.request = <R,>(method: string, params: unknown, opts?: Parameters<typeof link.request>[2]) => method === "tree.sent" ? Promise.reject(new ContractError("offline", "asleep")) : request<R>(method, params, opts);
  await expect(laptop.node.tree.move("home/Studio/empty", "home/Laptop1/empty", user)).rejects.toThrow("has the files");
  expect(existsSync(join(studio.home, "empty"))).toBe(true);
  expect(existsSync(join(laptop.home, "empty"))).toBe(true);
});
