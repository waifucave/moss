// What the engine says by itself, by its key: the apps say it in the person's language (`toldOf` and `toldWords` in the plugin SDK).
import { z } from "zod";
import { utf16 } from "./strings";

/** One of the engine's own sentences by its key in the apps' lists (`said.twoRelaysAreOnSoMoss`) and the names in it: the app that shows it says it in the person's
 *  language. The English sentence always goes with it, for an app that doesn't know the key. */
export const Told = z.object({ key: utf16(100, 1).regex(/^[a-z]+\.[A-Za-z0-9]+$/), names: z.record(utf16(40, 1), utf16(400)).optional() });
export type Told = z.infer<typeof Told>;

/** A notification's words by their keys: its title, and its body line by line. Each only where every word of it is one of the lists'. */
export const AlertTold = z.object({ title: Told.optional(), body: z.array(Told).max(16).optional() });
export type AlertTold = z.infer<typeof AlertTold>;
