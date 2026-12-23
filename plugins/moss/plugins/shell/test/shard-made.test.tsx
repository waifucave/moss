// The person makes a shard in the creator; what it hands over to be kept is what gives the window its colour.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { DEFAULT_SHARD, readShard, shardBot, ShardCreator, type ShardDesign } from "@waifucave/moss-plugin-sdk/ui";
import { personColour } from "../client/person-colour";

afterEach(cleanup);

const make = async (...labels: string[]): Promise<ShardDesign> => {
  let kept: ShardDesign | undefined;
  const view = render(<ShardCreator value={DEFAULT_SHARD} onCancel={() => undefined} onSave={async (d) => { kept = d; }} />);
  for (const label of labels) fireEvent.click(view.getByRole("button", { name: label }));
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(kept).toBeDefined());
  // Kept as text, read back as the shell reads it.
  return readShard(JSON.stringify(kept));
};

describe("a shard made in the creator", () => {
  test("shuffled, with a shape and pieces of the person's choice: the window wears the colour that came with it", async () => {
    const mine = await make("Shuffle", "Pebble", "5");
    expect([mine.shape, mine.pieces, mine.seam, mine.seed === DEFAULT_SHARD.seed]).toEqual(["pebble", 5, undefined, false]);
    expect(personColour(mine)["--cl-person"]).toBe(shardBot({ seed: mine.seed }).seam);
  });

  test("with one of the ready colours: the window wears that colour", async () => {
    expect(personColour(await make("Shuffle", "Mint"))["--cl-person"]).toBe("#59B98C");
  });
});
