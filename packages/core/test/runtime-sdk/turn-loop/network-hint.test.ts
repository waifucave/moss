import { expect, test } from "bun:test";
import { NO_NETWORK_HINT, noNetworkHint, showsNoNetwork } from "../../../src/runtime-sdk/turn-loop/network-hint";

const sandboxed = { command: "curl https://example.com" };

test("a failure that says the name could not be resolved, or the connection failed, gets the one line (the three systems' wordings)", () => {
  for (const out of [
    "curl: (6) Could not resolve host: example.com\n[exit 6]",
    "ssh: Could not resolve hostname github.com: Temporary failure in name resolution\n[exit 255]",
    "curl: (6) Could not resolve host\nping: nodename nor servname provided, or not known",
    "wget: unable to resolve host address 'x'\nName or service not known",
    "fatal: unable to access 'https://x/y.git/': Failed to connect to x port 443 after 3 ms: Network is unreachable",
    "error: getaddrinfo ENOTFOUND registry.npmjs.org",
    "npm ERR! code EAI_AGAIN",
    "Invoke-WebRequest : The remote name could not be resolved: 'example.com'",
    "Invoke-WebRequest : Unable to connect to the remote server",
    "ping: No such host is known.",
    "curl: (7) Failed to connect to example.com port 443: Connection refused",
  ]) {
    expect(`${showsNoNetwork(out)}:${out.slice(0, 30)}`).toBe(`true:${out.slice(0, 30)}`);
    expect(noNetworkHint(sandboxed, out, true)).toBe(NO_NETWORK_HINT);
  }
  expect(NO_NETWORK_HINT).toContain("outside the sandbox");
});

test("an ordinary failure gets no such line", () => {
  for (const out of [
    "cat: nope.txt: No such file or directory\n[exit 1]",
    "error TS2304: Cannot find name 'x'.\n[exit 2]",
    "Permission denied\n[exit 126]",
    "FAIL  test/a.test.ts\n1 fail\n[exit 1]",
    "grep: network.log: no match for 'resolve'",
    "curl: (7) Failed to connect to localhost port 3000: Connection refused",
    "Error: connect ECONNREFUSED 127.0.0.1:5432",
    "",
  ]) {
    expect(`${showsNoNetwork(out)}:${out.slice(0, 30)}`).toBe(`false:${out.slice(0, 30)}`);
    expect(noNetworkHint(sandboxed, out, true)).toBeUndefined();
  }
});

test("a command that did not fail, or already ran outside the sandbox, gets none", () => {
  const out = "curl: (6) Could not resolve host: example.com";
  expect(noNetworkHint(sandboxed, out, false)).toBeUndefined();
  expect(noNetworkHint({ ...sandboxed, dangerouslyDisableSandbox: true }, out, true)).toBeUndefined();
  expect(noNetworkHint({ ...sandboxed, dangerouslyDisableSandbox: false }, out, true)).toBe(NO_NETWORK_HINT);
  expect(noNetworkHint(undefined, out, true)).toBe(NO_NETWORK_HINT);
});
