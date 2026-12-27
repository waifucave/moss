import { windowText } from "../window-text";
import { MATERIALS } from "@waifucave/moss-plugin-sdk/ui/faces";
import type { BotFace } from "../../shared/view";
import { Face } from "./Face";

export type Material = NonNullable<BotFace["material"]>;

export function MaterialPicker({ name, face, onPick }: { name: string; face: BotFace; onPick: (material: Material) => void }) {
  return (
    <div className="bot-materials" role="group" aria-label={windowText("moss.bots.material")}>
      {MATERIALS.map((material) => (
        <button key={material} type="button" aria-pressed={(face.material ?? "flat") === material}
          data-material={material} onClick={() => onPick(material)}>
          <Face name={name} face={{ ...face, material }} mood="idle" size={32} surface="page" />
          {material.charAt(0).toUpperCase() + material.slice(1)}
        </button>
      ))}
    </div>
  );
}
