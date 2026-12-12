import { describe, expect, test } from "bun:test";
import { beside, classifyMedia, dirOf, findRecorded, relativeInside } from "../shared/fence";

describe("a recorded media path: inside the project's folder or missing", () => {
  test("a plain name or a path below the folder is inside", () => {
    expect(classifyMedia("clip.png")).toEqual({ inside: true, rel: "clip.png" });
    expect(classifyMedia("media/clip.png")).toEqual({ inside: true, rel: "media/clip.png" });
    expect(classifyMedia("./media/./clip.png")).toEqual({ inside: true, rel: "media/clip.png" });
    expect(classifyMedia("media\\deep\\clip.png")).toEqual({ inside: true, rel: "media/deep/clip.png" });
  });

  test("the editor's own form of a path beside the project (under its /projects/ folder) is the same name", () => {
    expect(classifyMedia("/projects/clip.png")).toEqual({ inside: true, rel: "clip.png" });
    expect(classifyMedia("/projects/media/clip.png")).toEqual({ inside: true, rel: "media/clip.png" });
  });

  test("a path with .. is never inside, even one that would come back", () => {
    for (const p of ["../clip.png", "media/../../clip.png", "media/../clip.png", "/projects/../clip.png", "..\\clip.png", ".."]) {
      const r = classifyMedia(p);
      expect(r.inside).toBe(false);
      expect(r.inside === false && r.why).toContain("..");
    }
  });

  test("an absolute path is never inside: a rooted path, a drive, a share, a URL", () => {
    for (const p of ["/Users/x/clip.png", "/files/clip.png", "/clip.png", "C:\\Users\\x\\clip.png", "c:/clip.png", "\\\\server\\share\\clip.png", "//server/share/clip.png", "file:///tmp/clip.png", "https://example.com/clip.png"]) {
      const r = classifyMedia(p);
      expect(r.inside).toBe(false);
      expect(r.inside === false && r.why).toContain("absolute");
    }
  });

  test("nothing, a folder-like name, a control character: not inside", () => {
    for (const p of ["", "   ", ".", "./", "media/", "a\u0000b.png", "a\nb.png"]) expect(classifyMedia(p).inside).toBe(false);
  });

  test("the refusal says why, in plain words", () => {
    expect(classifyMedia("../x.png")).toEqual({ inside: false, why: "a path with .. is never read" });
    expect(classifyMedia("/Users/x/x.png")).toEqual({ inside: false, why: "an absolute path is never read: only files in the project's own folder or below it" });
  });
});

describe("where a recorded name is read from", () => {
  test("beside a project at a tree path: its folder plus the name", () => {
    expect(dirOf("home/mac/work/Edit.fcproj")).toBe("home/mac/work");
    expect(beside("home/mac/work/Edit.fcproj", "clip.png")).toBe("home/mac/work/clip.png");
    expect(beside("home/mac/work/Edit.fcproj", "media/clip.png")).toBe("home/mac/work/media/clip.png");
  });

  test("a project at the top of a tree has the name as it is", () => {
    expect(dirOf("Edit.fcproj")).toBe("");
    expect(beside("Edit.fcproj", "clip.png")).toBe("clip.png");
  });

  test("a name that is not inside is never joined", () => {
    expect(() => beside("home/mac/work/Edit.fcproj", "../clip.png")).toThrow("..");
    expect(() => beside("home/mac/work/Edit.fcproj", "/etc/clip.png")).toThrow("absolute");
  });

  test("the name a file has relative to a folder, when it is below it", () => {
    expect(relativeInside("home/mac/work", "home/mac/work/clip.png")).toBe("clip.png");
    expect(relativeInside("home/mac/work", "home/mac/work/media/clip.png")).toBe("media/clip.png");
    expect(relativeInside("home/mac/work", "home/mac/other/clip.png")).toBeUndefined();
    expect(relativeInside("home/mac/work", "home/mac/work2/clip.png")).toBeUndefined();
    expect(relativeInside("home/mac/work", "home/mac/work")).toBeUndefined();
    expect(relativeInside("", "clip.png")).toBe("clip.png");
  });

  test("case does not make a file outside the folder look inside it, and does not hide one that is", () => {
    expect(relativeInside("home/mac/Work", "home/mac/work/clip.png")).toBe("clip.png");
    expect(relativeInside("home/mac/Work", "home/mac/Elsewhere/clip.png")).toBeUndefined();
  });
});

describe("the string a project records for a file", () => {
  test("the exact string, as written, that names the file inside the folder", () => {
    expect(findRecorded('{"a":{"path":"./media/clip.png"},"b":"x"}', "media/clip.png")).toBe("./media/clip.png");
    expect(findRecorded('{"path":"clip.png"}', "clip.png")).toBe("clip.png");
    expect(findRecorded('{"path":"../clip.png","q":"/Users/x/clip.png"}', "clip.png")).toBeUndefined();
    expect(findRecorded('{"path":"a\\\\b.png"}', "a/b.png")).toBe("a\\b.png");
  });
});
