import { expect, test } from "bun:test";
import { PreviewLifetime } from "../preview-lifetime";

const id = "6A8E3D1B-0C2F-4B7A-9E55-1D2C3B4A5F60";
test("only a successful boot leaves cleanup, and only its caller is disclosed", async () => {
  const events: (string | undefined)[] = [];
  let stopped = 0;
  const life = new PreviewLifetime(async (s) => { events.push(s); });
  const stop = async () => { stopped++; };
  life.observed(["simctl", "bootstatus", id], "other", stop);
  life.observed(["simctl", "boot", "all"], "other", stop);
  await life.stop();
  expect(stopped).toBe(0);
  life.observed(["simctl", "boot", id], "owner", stop);
  await life.ended("other");
  await life.ended("owner");
  await life.quit();
  await life.stop();
  expect(events).toEqual(["owner", undefined]);
  expect(stopped).toBe(1);
  life.observed(["simctl", "boot", id], undefined, stop);
  life.observed(["simctl", "shutdown", id], undefined, stop);
  await life.stop();
  expect(stopped).toBe(1);
});
