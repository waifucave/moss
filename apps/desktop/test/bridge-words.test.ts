// A call of a page's that fails gives the reason alone: every page shows that text to the person.
import { describe, expect, test } from "bun:test";
import { bridgeWords } from "../src/main/ui/bridge-words";

describe("a failed call's words", () => {
  test("without the bridge's own and the error's class before them", () => {
    expect(bridgeWords("Error invoking remote method 'moss:api': LayerError: That branch is open elsewhere.")).toBe("That branch is open elsewhere.");
    expect(bridgeWords("Error invoking remote method 'moss:user-send': Error: Not delivered: Studio is off")).toBe("Not delivered: Studio is off");
    expect(bridgeWords("the connection closed")).toBe("the connection closed");
    expect(bridgeWords("Error invoking remote method 'moss:composer': LayerError: the engine said: no such model")).toBe("the engine said: no such model");
  });

  test("a side that is still starting keeps its name, by which a page asks again", () => {
    expect(bridgeWords("Error invoking remote method 'moss:api': NotYetError: the routine engine is starting")).toBe("NotYetError: the routine engine is starting");
  });
});
