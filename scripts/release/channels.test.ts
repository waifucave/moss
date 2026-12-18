// The three kinds of release (a full release, a beta, a promoted beta) against the two readers of update files (a latest user's and a
// beta user's), built from the artifact table and the promote helpers. The rule: a beta user takes a newer full release too; a latest
// user never sees a beta.
import { describe, expect, test } from "bun:test";
import { appFeedFile, APP_KEYS, expectedArtifacts, RELEASE_OSES } from "./artifacts";
import { BETA_FEED, promotedName } from "./publish";

const version = "9.9.9";
const feedsOf = (names: string[]): Set<string> => new Set(names.filter((n) => n.endsWith(".yml")));
const full = feedsOf(RELEASE_OSES.flatMap((os) => expectedArtifacts(version, os, "latest")));
const beta = feedsOf(RELEASE_OSES.flatMap((os) => expectedArtifacts(version, os, "beta")));
const promoted = new Set([...beta, ...[...beta].filter((n) => BETA_FEED.test(n)).map(promotedName)]);

/** The update files an app reads on `channel`: each app on each system. */
const reads = (channel: "latest" | "beta"): string[] => APP_KEYS.flatMap((app) => RELEASE_OSES.map((os) => appFeedFile(app, channel, os)));
const finds = (release: Set<string>, channel: "latest" | "beta"): boolean => reads(channel).every((n) => release.has(n));
const seesNone = (release: Set<string>, channel: "latest" | "beta"): boolean => reads(channel).every((n) => !release.has(n));

describe("which release each channel's reader finds", () => {
  test("a full release is read by both readers: a beta user takes it, a latest user takes it", () => {
    expect(finds(full, "latest")).toBe(true);
    expect(finds(full, "beta")).toBe(true);
  });

  test("a beta release is read by the beta reader and never by the latest one", () => {
    expect(finds(beta, "beta")).toBe(true);
    expect(seesNone(beta, "latest")).toBe(true);
  });

  test("a promoted beta is read by both readers, under the names a full release has", () => {
    expect(finds(promoted, "latest")).toBe(true);
    expect(finds(promoted, "beta")).toBe(true);
    for (const n of reads("latest")) expect(full.has(n), n).toBe(true);
  });
});
