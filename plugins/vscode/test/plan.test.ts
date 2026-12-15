// What this computer runs and how: the server entry for each system, the arguments and environment it is given, the
// session's folder on this computer's disk and the address the panel frames. Pure functions; nothing starts.
import { describe, expect, test } from "bun:test";
import { nativeFolder, pageUrl, panelUrl, SERVE_ENV, serveArgs, SERVER_ENTRIES, serverEntryFor } from "../shared/plan";

describe("the server entry for this computer's system", () => {
  test("each system the editor is built for picks its own entry; Windows is windows-x64 in MOSS's names and win32 in Node's", () => {
    expect(serverEntryFor("darwin", "arm64")).toEqual({ platform: "darwin-arm64", name: "editor", program: "staged:server/node", node: "node" });
    expect(serverEntryFor("linux", "x64")?.program).toBe("staged:server/node");
    expect(serverEntryFor("linux", "arm64")?.program).toBe("staged:server/node");
    expect(serverEntryFor("win32", "x64")).toEqual({ platform: "windows-x64", name: "editor-windows", program: "staged:server/node.exe", node: "node.exe" });
  });

  test("macOS on Intel and a system with no build have no entry", () => {
    expect(serverEntryFor("darwin", "x64")).toBeUndefined();
    expect(serverEntryFor("win32", "arm64")).toBeUndefined();
    expect(serverEntryFor("freebsd", "x64")).toBeUndefined();
  });

  test("there is one entry for each platform, and four in all", () => {
    expect(SERVER_ENTRIES.map((e) => e.platform).sort()).toEqual(["darwin-arm64", "linux-arm64", "linux-x64", "windows-x64"]);
  });
});

describe("the server's arguments and environment", () => {
  test("it runs the staged server's server-main, named from its folder (the engine's working directory), on the host, port and token file the engine fills in, with no telemetry and its data in the plugin's folder", () => {
    expect(serveArgs("/Users/me/.moss/plugin-data/vscode")).toEqual([
      "out/server-main.js",
      "--host", "${host}",
      "--port", "${port}",
      "--connection-token-file", "${tokenFile}",
      "--accept-server-license-terms",
      "--telemetry-level", "off",
      "--server-data-dir", "/Users/me/.moss/plugin-data/vscode/server",
    ]);
  });

  test("the token file is named, as the engine requires of every server", () => {
    expect(serveArgs("/d").join(" ")).toContain("${tokenFile}");
  });

  test("the environment sets the framed-cookie switch and nothing else", () => {
    expect(SERVE_ENV).toEqual({ MOSS_EDITOR_FRAMED: "1" });
  });
});

describe("the session's folder on this computer's disk", () => {
  test("a folder under the computer's home in the tree is the same folder under the user's home", () => {
    expect(nativeFolder("home/Mac/proj/app", "Mac", "/Users/me", "darwin")).toBe("/Users/me/proj/app");
    expect(nativeFolder("home/Mac", "Mac", "/Users/me", "darwin")).toBe("/Users/me");
    expect(nativeFolder("home/mac/proj", "Mac", "/home/me", "linux")).toBe("/home/me/proj");
  });

  test("on Windows it takes the drive and the backslashes", () => {
    expect(nativeFolder("home/PC/proj/app", "PC", "C:\\Users\\me", "win32")).toBe("C:\\Users\\me\\proj\\app");
  });

  test("a folder the tree puts elsewhere, one with no computer, or one with a dot segment, has no path here", () => {
    expect(nativeFolder("home/Other/proj", "Mac", "/Users/me", "darwin")).toBeUndefined();
    expect(nativeFolder("tmp/proj", "Mac", "/Users/me", "darwin")).toBeUndefined();
    expect(nativeFolder(undefined, "Mac", "/Users/me", "darwin")).toBeUndefined();
    expect(nativeFolder("home/Mac/../x", "Mac", "/Users/me", "darwin")).toBeUndefined();
    expect(nativeFolder("home/Mac/proj", "Mac", "", "darwin")).toBeUndefined();
  });
});

describe("the page the panel frames", () => {
  test("it is the server's address with the token and the folder, each encoded", () => {
    expect(panelUrl("http://127.0.0.1:41234", "ab12", "/Users/me/my proj/é&x")).toBe("http://127.0.0.1:41234/?tkn=ab12&folder=%2FUsers%2Fme%2Fmy%20proj%2F%C3%A9%26x");
    expect(panelUrl("http://127.0.0.1:41234/", "a b+c/=", "/p")).toBe("http://127.0.0.1:41234/?tkn=a%20b%2Bc%2F%3D&folder=%2Fp");
  });

  test("a Windows folder is given in the editor's form, /c:/Users/me/proj", () => {
    expect(panelUrl("http://127.0.0.1:5000", "t", "C:\\Users\\me\\proj")).toBe("http://127.0.0.1:5000/?tkn=t&folder=%2Fc%3A%2FUsers%2Fme%2Fproj");
    expect(panelUrl("http://127.0.0.1:5000", "t", "D:/work")).toBe("http://127.0.0.1:5000/?tkn=t&folder=%2Fd%3A%2Fwork");
  });

  test("with no folder it opens the editor with none", () => {
    expect(panelUrl("http://127.0.0.1:5000", "t")).toBe("http://127.0.0.1:5000/?tkn=t");
  });
});

describe("the page the frame shows once the token cookie is set", () => {
  test("it is the server's address and the folder, with no token", () => {
    expect(pageUrl("http://127.0.0.1:41234", "/Users/me/my proj")).toBe("http://127.0.0.1:41234/?folder=%2FUsers%2Fme%2Fmy%20proj");
    expect(pageUrl("http://127.0.0.1:41234/")).toBe("http://127.0.0.1:41234/");
    expect(pageUrl("http://127.0.0.1:5000", "C:\\Users\\me\\proj")).toBe("http://127.0.0.1:5000/?folder=%2Fc%3A%2FUsers%2Fme%2Fproj");
    expect(pageUrl("http://127.0.0.1:5000", "/p")).not.toContain("tkn");
  });
});
