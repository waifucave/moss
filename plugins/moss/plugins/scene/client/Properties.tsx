import type { SceneNode } from "../shared/doc";
import type { Op } from "../shared/ops";
import { Field, VecField } from "./fields";
import { S } from "./strings";

export function Properties({ node, send }: { node: SceneNode | undefined; send(op: Op): void }) {
  if (node === undefined) return <p className="moss-scene__hint">{S.none}</p>;
  const ref = node.id;
  const m = node.material ?? {};
  const patch = (material: Record<string, string | number | null>) => send({ op: "setMaterial", ref, material } as Op);
  return (
    <section className="moss-scene__props" aria-label={S.properties}>
      <label className="moss-scene__line">
        <span className="moss-scene__label">{S.name}</span>
        <Field label={S.name} value={node.name} onCommit={(name) => name.trim() !== "" && name !== node.name && send({ op: "rename", ref, name: name.trim() })} />
      </label>
      <VecField label={S.position} axes={S.axes} value={node.position} onCommit={(position) => send({ op: "transform", ref, position })} />
      <VecField label={S.rotation} axes={S.axes} value={node.rotation} onCommit={(rotation) => send({ op: "transform", ref, rotation })} />
      <VecField label={S.scaleField} axes={S.axes} value={node.scale} min={0.000001} onCommit={(scale) => send({ op: "transform", ref, scale })} />
      <label className="moss-scene__line">
        <input type="checkbox" aria-label={S.visible} checked={node.visible} onChange={(e) => send({ op: "setVisible", ref, visible: e.target.checked })} />
        <span>{S.visible}</span>
      </label>
      <div className="moss-scene__material" role="group" aria-label={S.material}>
        <span className="moss-scene__label">{S.material}</span>
        <div className="moss-scene__line">
          <Field label={S.color} type="color" value={m.color ?? "#b8b8b8"} onCommit={(color) => patch({ color })} />
          {m.color !== undefined ? <button type="button" className="moss-scene__link" onClick={() => patch({ color: null })}>{S.noColor}</button> : null}
        </div>
        {(["metalness", "roughness", "opacity"] as const).map((k) => (
          <label className="moss-scene__line" key={k}>
            <span className="moss-scene__label">{S[k]}</span>
            <Field label={S[k]} type="range" min={0} max={1} step={0.01} value={String(m[k] ?? (k === "opacity" ? 1 : 0.5))} onCommit={(v) => patch({ [k]: Number(v) })} />
          </label>
        ))}
        {node.material !== undefined ? <button type="button" className="moss-scene__link" onClick={() => send({ op: "setMaterial", ref, material: null })}>{S.resetMaterial}</button> : null}
      </div>
    </section>
  );
}
