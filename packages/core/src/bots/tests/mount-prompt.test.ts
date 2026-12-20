// What a bot is told about the other computers' files (lane XC's slice d): the live folder only where a mount is had;
// the cp/mv forms only where none is.
import { describe, expect, test } from "bun:test";
import { otherComputersLine } from "../prompt";

describe("the other environments' files in the bot's prompt", () => {
  test("with a mount: the live folder, no cd needed, cd still runs there, writes only where the command was let; no cp/mv form", () => {
    const line = otherComputersLine({ computer: "Studio", scratch: "/s/bots/luna/scratch", mount: {} });
    // Lane FS's measured costs: whole-project work goes to the computer (route.test.ts pins the forms this promises).
    expect(line).toContain("For git, builds and anything that walks a whole project in another environment's folder, start the command with `cd home/<Environment>/…`: it runs in that environment, where the files are local. The folder under `home/` is for this environment's own tools reading or editing those files.");
    expect(otherComputersLine({ computer: "Studio", scratch: "/s/bots/luna/scratch" })).not.toContain("walks a whole project");
    expect(line).toContain("/s/bots/luna/scratch/home/<Environment>/");
    expect(line).toContain("doesn't `cd` into another environment reaches every environment's files there");
    expect(line).toContain("`cd home/…` into another environment runs in that environment");
    expect(line).toContain("only in the folder that command was let write");
    expect(line).toContain("A job that goes on writing there after its command has returned (a plain `&` job ends with its command on Linux and Windows) is started with `run_in_background`: its write access then lasts as long as the job.");
    expect(line).not.toContain("only `cp` and `mv` move files between environments");
    expect(line).toContain("`cd home/<Environment>/x && git init`");
    expect(line).toContain("nothing you run can create, rename or remove anything directly there");
    expect(line).toContain("A command run outside the sandbox doesn't get the live folder");
  });

  test("macOS (condition 25 not yet): the live folder is read-only, and the line names what the bot can do instead", () => {
    const line = otherComputersLine({ computer: "Studio", scratch: "/s/x", mount: { readOnly: true } });
    expect(line).toContain("in this environment it is read-only");
    expect(line).toContain("use Write and Edit with their home/<Environment>/… path, run the command there (`cd home/<Environment>/… && …`), or copy with `cp` and `mv` between home/ paths");
    expect(line).not.toContain("only in the folder that command was let write");
    expect(line).toContain("reaches every environment's files there as local files, read live");
  });

  test("macOS: the live folder is written through where the command was let write, and an `Operation not permitted` there is explained (Network Volumes in Files & Folders)", () => {
    const line = otherComputersLine({ computer: "Studio", scratch: "/s/x", mount: { macPrivacy: true } });
    expect(line).toContain("only in the folder that command was let write");
    expect(line).toContain("If a command gets `Operation not permitted` on a folder under home/<Environment>/, this Mac hasn't let MOSS read network volumes: tell the person to turn on Network Volumes for MOSS (it may be listed as moss-core) in System Settings, Privacy & Security, Files & Folders");
    expect(otherComputersLine({ computer: "Studio", scratch: "/s/x", mount: {} })).not.toContain("Network Volumes");
  });

  test("without one: as before, cp and mv carry files between environments", () => {
    const line = otherComputersLine({ computer: "Studio", scratch: "/s/x" });
    expect(line).toContain("only `cp` and `mv` move files between environments");
    expect(line).not.toContain("live folder");
  });
});

describe("the devices block", () => {
  test("names the cp/mv form only without a mount", async () => {
    const { devicesBlock } = await import("../../runtime-sdk/turn-loop/prompt");
    expect(devicesBlock("Studio", undefined)).toContain("only `cp` and `mv` move files between environments");
    const m = devicesBlock("Studio", undefined, true);
    expect(m).not.toContain("only `cp` and `mv`");
    expect(m).toContain("live folder in your scratch folder, home/<Environment>/");
  });

  test("the whole prompt follows `mounted` (this environment can have a live folder), never one environment's state", async () => {
    const { harnessPrompt } = await import("../../runtime-sdk/turn-loop/prompt");
    const base = { bot: { id: "luna", name: "Luna", instructions: "" }, kind: "bot" as const, computer: "Studio" };
    expect(harnessPrompt(base)).toContain("only `cp` and `mv` move files between environments");
    expect(harnessPrompt({ ...base, mounted: true })).toContain("live folder in your scratch folder, home/<Environment>/");
  });
});
