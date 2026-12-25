import { expect, test } from "bun:test";
import { inWorktree, projectOf } from "../client/worktrees";

const shop = { computer: "Studio", root: "home/Studio/work/web-app", repository: "example/web-app", branch: "main" };
const tree = (name: string, more: object = {}) => ({ computer: "Studio", root: `home/Studio/MOSS/worktrees/web-app/${name}`, repository: "example/web-app", worktree: true, branch: `moss/${name}`, ...more });

test("a worktree's session stands under its project's own folder, two of them under the same one", () => {
  const listed = [shop, tree("soft-comet"), tree("quiet-reef")];
  for (const s of listed.slice(1)) expect(projectOf(s, listed)).toEqual({ path: "home/Studio/work/web-app", name: "web-app" });
  expect(projectOf(shop, listed)).toBeUndefined();
});

test("it does from the first moment, before its folder was read, and another folder of that name on another environment isn't taken", () => {
  const fresh = { computer: "Studio", root: "home/Studio/MOSS/worktrees/web-app/soft-comet" };
  expect(inWorktree(fresh)).toBe(true);
  expect(projectOf(fresh, [shop, fresh])).toEqual({ path: "home/Studio/work/web-app", name: "web-app" });
  expect(projectOf(fresh, [{ ...shop, computer: "Laptop", root: "home/Laptop/work/web-app" }, fresh])).toEqual({ name: "web-app" });
});

test("a project that isn't on GitHub: its worktrees go by their own folder's name, and stand under it all the same", () => {
  const plain = { computer: "Studio", root: "home/Studio/work/mobile-app", repository: "mobile-app", branch: "main" };
  const s = { computer: "Studio", root: "home/Studio/MOSS/worktrees/mobile-app/lively-comet", repository: "lively-comet", worktree: true, branch: "moss/lively-comet" };
  expect(projectOf(s, [plain, s])).toEqual({ path: plain.root, name: "mobile-app" });
});

test("with no session in the project's own folder the worktrees share one place by the project's name", () => {
  expect(projectOf(tree("soft-comet"), [tree("soft-comet"), tree("quiet-reef")])).toEqual({ name: "web-app" });
  // One the person made themselves, anywhere: its repository says the name; not read yet, it is a folder like any other.
  expect(projectOf({ computer: "Studio", root: "home/Studio/trees/cart-fix", repository: "example/web-app", worktree: true }, [])).toEqual({ name: "web-app" });
  expect(projectOf({ computer: "Studio", root: "home/Studio/trees/cart-fix" }, [])).toBeUndefined();
});

test("a folder inside the repository finds the project that is that folder", () => {
  const desk = { ...shop, root: "home/Studio/work/web-app/apps/desk" };
  expect(projectOf(tree("soft-comet/apps/desk"), [shop, desk])!.path).toBe(desk.root);
  expect(projectOf(tree("soft-comet"), [desk, shop])!.path).toBe(shop.root);
});
