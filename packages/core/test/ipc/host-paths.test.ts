import { describe, expect, test } from "bun:test";
import * as nodePath from "node:path";
import { SessionCreateParams, SessionSetCwdParams, TrustDirParams, SessionSetDirsParams, MemoryListParams } from "@waifucave/moss-protocol";
import { hostAbsoluteDirIssue, nonHostDirectoryFields } from "../../src/ipc/host-paths";

describe("a directory the request names must be absolute on this environment", () => {
  test("on a POSIX host a POSIX path is taken, a Windows path is refused", () => {
    expect(hostAbsoluteDirIssue("/Users/x/proj", nodePath.posix)).toBeNull();
    expect(hostAbsoluteDirIssue("C:\\Users\\x", nodePath.posix)).not.toBeNull();
    expect(hostAbsoluteDirIssue("C:/Users/x", nodePath.posix)).not.toBeNull();
    expect(hostAbsoluteDirIssue("\\\\server\\share\\x", nodePath.posix)).not.toBeNull();
  });
  test("on a Windows host a drive path and a UNC path are taken, a bare root is refused", () => {
    expect(hostAbsoluteDirIssue("C:\\Users\\x", nodePath.win32)).toBeNull();
    expect(hostAbsoluteDirIssue("C:/Users/x", nodePath.win32)).toBeNull();
    expect(hostAbsoluteDirIssue("\\\\server\\share\\x", nodePath.win32)).toBeNull();
    for (const root of ["C:\\", "C:/", "\\\\server\\share", "\\\\server\\share\\"]) expect(hostAbsoluteDirIssue(root, nodePath.win32)).not.toBeNull();
  });
  test("a request's directory fields are read off its schema, whatever the wrapper", () => {
    expect(nonHostDirectoryFields(SessionSetCwdParams, { sessionId: "s", cwd: "C:\\x" }, nodePath.posix)).toEqual(["cwd"]);
    expect(nonHostDirectoryFields(SessionSetCwdParams, { sessionId: "s", cwd: "/x" }, nodePath.posix)).toEqual([]);
    expect(nonHostDirectoryFields(SessionCreateParams, { scope: "global", cwd: "C:\\x" }, nodePath.posix)).toEqual(["cwd"]);
    expect(nonHostDirectoryFields(SessionCreateParams, { scope: "global" }, nodePath.posix)).toEqual([]);
    expect(nonHostDirectoryFields(TrustDirParams, { path: "C:\\x" }, nodePath.posix)).toEqual(["path"]);
    expect(nonHostDirectoryFields(SessionSetDirsParams, { sessionId: "s", op: "add", path: "C:\\x" }, nodePath.posix)).toEqual(["path"]);
    expect(nonHostDirectoryFields(MemoryListParams, { scope: "project", cwd: "C:\\x" }, nodePath.posix)).toEqual(["cwd"]);
    expect(nonHostDirectoryFields(TrustDirParams, { path: "C:\\x" }, nodePath.win32)).toEqual([]);
  });
  test("a field that is not a directory is left alone", () => {
    expect(nonHostDirectoryFields(MemoryListParams, { scope: "user" }, nodePath.posix)).toEqual([]);
    expect(nonHostDirectoryFields(SessionSetDirsParams, { sessionId: "C:\\x", op: "add", path: "/x" }, nodePath.posix)).toEqual([]);
  });
});
