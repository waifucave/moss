import { expect, test } from "bun:test";
import { NO_NETWORK_HINT, NO_NETWORK_TELL_HINT, noNetworkHint, showsNoNetwork } from "../../../src/runtime-sdk/turn-loop/network-hint";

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

test("a git failure against the command's own machine gets no line; against a far host it does", () => {
  expect(showsNoNetwork("fatal: unable to access 'http://localhost:3000/r.git/': Failed to connect to localhost port 3000 after 1 ms: Couldn't connect to server")).toBe(false);
  expect(showsNoNetwork("fatal: unable to access 'http://127.0.0.1:8080/r.git/': Failed to connect to 127.0.0.1 port 8080: Connection refused")).toBe(false);
  expect(showsNoNetwork("fatal: unable to access 'https://github.com/x/y.git/': Failed to connect to github.com port 443 after 3 ms")).toBe(true);
  expect(showsNoNetwork("fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com")).toBe(true);
});

test("a session that cannot ask to leave the sandbox is told to tell the person; another environment's call gets nothing", () => {
  const out = "curl: (6) Could not resolve host: example.com";
  expect(noNetworkHint(sandboxed, out, true, true)).toBe(NO_NETWORK_HINT);
  const told = noNetworkHint(sandboxed, out, true, false);
  expect(told).toBe(NO_NETWORK_TELL_HINT);
  expect(told).toContain("Tell the person that this command needs the network");
  expect(told).not.toContain("outside the sandbox");
  expect(noNetworkHint(sandboxed, out, true, true, true)).toBeUndefined();
  expect(noNetworkHint(sandboxed, out, true, false, true)).toBeUndefined();
});
