import type { BotFace } from "../../shared/view";
import { Face } from "./Face";

export type Material = NonNullable<BotFace["material"]>;
const labels = { flat: "Flat", glow: "Glow" } satisfies Record<Material, string>;

export function MaterialPicker({ name, face, onPick }: { name: string; face: BotFace; onPick: (material: Material) => void }) {
  return (
    <div className="bot-materials" role="group" aria-label="Material">
      {(Object.keys(labels) as Material[]).map((material) => (
        <button key={material} type="button" aria-pressed={(face.material ?? "flat") === material}
          data-material={material} onClick={() => onPick(material)}>
          <Face name={name} face={{ ...face, material }} mood="idle" size={32} surface="page" />
          {labels[material]}
        </button>
      ))}
    </div>
  );
}
