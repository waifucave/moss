// The families of the voices, of who writes down what is said and of who holds a talk (`family-models.json`, generated from the catalog).
import { modelFamilies } from "@waifucave/moss-plugin-sdk/model-families";
import rows from "../family-models.json" with { type: "json" };

export const VOICES = modelFamilies(rows.voice), LISTENERS = modelFamilies(rows.speech), TALKERS = modelFamilies(rows.conversation);
