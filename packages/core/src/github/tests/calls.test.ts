// What a gh call is: a look, an act, the sandbox's own work, or not part of it.
import { describe, expect, test } from "bun:test";
import { filesOf, ghCall, optionsOf, placesOf, quoted, repoOf } from "../calls";

const kind = (line: string) => ghCall(line.split(" ")).kind;

describe("a gh call", () => {
  test("looking is a look", () => {
    for (const l of ["repo list", "search code hello --repo acme/thing", "issue view 3", "pr diff 7 -R acme/thing", "pr ls", "run view 12 --log", "api repos/acme/thing", "api -X GET search/code -f q=hello", "api graphql -f query={viewer{login}}", "auth status", "status", "pr merge --help", "release download v1"]) expect([l, kind(l)]).toEqual([l, "look"]);
  });
  test("what changes something, or others see, is an act", () => {
    for (const l of ["pr create --title a --body b", "issue comment 3 --body hi", "pr merge 7 --squash", "issue close 3", "repo delete acme/thing --yes", "workflow run build.yml", "run rerun 12", "api -X DELETE repos/acme/thing", "api repos/acme/thing/issues -f title=a", "api --method=PATCH repos/acme/thing", "api -XPOST repos/acme/thing/forks", "api graphql -f query=mutation{x}", "api graphql -F query=@q.graphql", "release create v1", "secret set A"]) expect([l, kind(l)]).toEqual([l, "act"]);
  });
  test("cloning and checking out are the sandbox's own work", () => {
    expect(["repo clone acme/thing", "pr checkout 7", "co 7"].map(kind)).toEqual(["clone", "checkout", "checkout"]);
  });
  test("the sign-in, aliases, extensions, another host and an unknown command are not part of it", () => {
    for (const l of ["auth token", "auth login", "auth logout", "auth refresh", "auth setup-git", "auth status --show-token", "auth status -t", "config set editor vi", "alias set a b", "extension install a/b", "ssh-key add k.pub", "codespace ssh", "api https://example.com/a", "api --hostname git.example.com user", "pr list -R git.example.com/a/b", "nonsense", "pr nonsense"]) expect([l, kind(l)]).toEqual([l, "refused"]);
  });
  test("a GraphQL question from a file is what the file says", () => {
    const l = ["api", "graphql", "-F", "query=@q.graphql"];
    expect([ghCall(l, "query { viewer { login } }").kind, ghCall(l, "mutation { a }").kind]).toEqual(["look", "act"]);
  });
  test("a repository by name or address, on github.com alone", () => {
    expect(["acme/thing", "https://github.com/acme/thing.git", "git@github.com:acme/thing.git", "ssh://git@github.com/acme/thing", "github.com/acme/thing"].map(repoOf)).toEqual(Array(5).fill("acme/thing"));
    expect(["thing", "https://example.com/acme/thing", "a/b/c", "../x", "https://github.com.example.com/a/b"].map(repoOf)).toEqual(Array(5).fill(undefined));
  });
});

test("its options, its places and the files it names are read from gh's own help", () => {
  const options = optionsOf("FLAGS\n  -c, --comments          View comments\n  -q, --jq expression     Filter\n      --web               Open\n  -F, --body-file file       Read\n");
  expect([...options]).toEqual([["--comments", false], ["-c", false], ["--jq", true], ["-q", true], ["--web", false], ["--body-file", true], ["-F", true]]);
  expect(placesOf(["-q", ".a", "7", "-c", "x"], options).map((p) => p.said)).toEqual(["7", "x"]);
  const at = (command: string, rest: string[]) => filesOf(command, rest, options).map((f) => [f.path, f.put("OWN")]);
  expect(at("pr comment", ["7", "-F", "note.md"])).toEqual([["note.md", "OWN"]]);
  expect(at("pr comment", ["7", "--body-file=note.md"])).toEqual([["note.md", "--body-file=OWN"]]);
  expect(at("api", ["x", "-F", "body=@note.md", "-F", "n=3", "--input", "-"])).toEqual([["note.md", "body=@OWN"], ["-", "OWN"]]);
  expect(at("release create", ["v1", "a.zip#The app"])).toEqual([["a.zip", "OWN#The app"]]);
  expect(at("pr view", ["7", "-q", ".body"])).toEqual([]);
  expect(quoted("it's a")).toBe("'it'\\''s a'");
});
