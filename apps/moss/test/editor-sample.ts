import { editorCatalogue } from "../src/shared/editors";
import office from "../../../plugins/office/moss.json";
import creative from "../../../plugins/creative/moss.json";
import boards from "../../../plugins/whiteboard/moss.json";
import media from "../../../plugins/media/moss.json";

export const sample = editorCatalogue([office, creative, boards, media].map(m => ({
  pluginId: m.id, ui: m.contributes.ui, capabilities: ["files"],
})));
