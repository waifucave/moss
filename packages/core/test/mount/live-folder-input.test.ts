// The live folder's own path, given to a file tool, goes to the other computer as its tree path (every OS).
import { describe, expect, test } from "bun:test";
import { liveFolderInput, liveFolderTreeTools } from "../../src/mount/live-folder-input";

const point = "/h/.moss/scratch/alpha/home/Beta";
const treePath = (p: string) => (p === point ? "home/Beta" : p.startsWith(`${point}/`) ? `home/Beta/${p.slice(point.length + 1)}` : undefined);

describe("a file tool given a live folder's own path", () => {
  test("file_path, path and notebook_path under the point become home/<Environment>/…; others are left as they are", () => {
    expect(liveFolderInput({ file_path: `${point}/project/tools.md` }, treePath)).toEqual({ file_path: "home/Beta/project/tools.md" });
    expect(liveFolderInput({ pattern: "*.md", path: `${point}/project` }, treePath)).toEqual({ pattern: "*.md", path: "home/Beta/project" });
    expect(liveFolderInput({ notebook_path: point }, treePath)).toEqual({ notebook_path: "home/Beta" });
    const own = { file_path: "/h/elsewhere/a.md" };
    expect(liveFolderInput(own, treePath)).toBe(own);
    expect(liveFolderInput("text", treePath)).toBe("text");
  });

  test("the tree tools are called with the tree path, for run and for the Read copy", async () => {
    const seen: unknown[] = [];
    const tools = { run: (_t: string, input: unknown, _c: number) => { seen.push(input); return "ok"; }, fetchShownLocally: async (input: unknown, _c: number) => { seen.push(input); return "copy"; } };
    const wrapped = liveFolderTreeTools(tools, treePath);
    expect(wrapped.run("Read", { file_path: `${point}/project/tools.md` }, 1)).toBe("ok");
    expect(await wrapped.fetchShownLocally!({ file_path: `${point}/x` }, 1)).toBe("copy");
    expect(seen).toEqual([{ file_path: "home/Beta/project/tools.md" }, { file_path: "home/Beta/x" }]);
  });
});
