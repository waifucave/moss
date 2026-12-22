// The Pose bar of the 3D panel: pins for the hands, feet, head and hips, Balance, Settle, Reset, and Rig for an unrigged mesh. With
// the 3D view it also puts the target handles on the figure (handles.ts): each move of a handle solves locally (the objects change,
// the scene doesn't), and letting go writes the pose to the scene once (`setPose`), within the plugin store's pace.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Object3D } from "three";
import type { ApplyResult } from "../../shared/contract";
import type { DocPose, SceneNode } from "../../shared/doc";
import { EFFECTORS, type Effector, type V3 } from "../../shared/ik";
import type { Op } from "../../shared/ops";
import { poseRigOf } from "../../shared/pose-rig";
import { PoseHandles, type HandleHost } from "./handles";
import { Poser } from "./poser";
import { P } from "./strings";

export interface PoseCtx {
  node: SceneNode | undefined;
  object: Object3D | undefined;
  send(op: Op): Promise<ApplyResult | undefined>;
  say(message: string | null): void;
  /** Rigs the node's mesh and saves it as a new file (the panel's: the files plugin writes it). */
  rig(): Promise<void>;
  /** The 3D view, for the handles; none: the bar's buttons only. */
  view?: HandleHost;
  /** A handle is held (true) or let go (false): the scene's own pose for the node waits meanwhile. */
  holding?(on: boolean): void;
}

type Pins = Partial<Record<Effector, boolean>>;

export function PoseBar({ ctx }: { ctx: PoseCtx }) {
  const { node, object, view } = ctx;
  const [pins, setPins] = useState<Pins>({ leftFoot: true, rightFoot: true });
  const [balance, setBalance] = useState(true);
  const [busy, setBusy] = useState(false);
  const why = useMemo(() => (object === undefined ? undefined : Poser.why(object)), [object]);
  const canRig = useMemo(() => object !== undefined && why !== undefined && node?.kind.type === "model" && Poser.canRig(object), [object, why, node]);
  const posable = object !== undefined && why === undefined;
  const roles = useMemo(() => {
    if (!posable) return [] as Effector[];
    const rig = poseRigOf(object!);
    return "error" in rig ? [] : EFFECTORS.filter((e) => rig.sk.roles[e] !== undefined);
  }, [object, posable]);
  // The handles read the live pins and balance without being made again.
  const live = useRef({ pins, balance, node, send: ctx.send, say: ctx.say, holding: ctx.holding });
  live.current = { pins, balance, node, send: ctx.send, say: ctx.say, holding: ctx.holding };
  const handles = useRef<PoseHandles | undefined>(undefined);

  const write = async (pose: DocPose | null) => {
    const n = live.current.node;
    if (n === undefined) return;
    await live.current.send({ op: "setPose", ref: n.id, pose });
  };

  useEffect(() => {
    if (view === undefined || object === undefined || !posable) return;
    let held: Partial<Record<Effector, V3>> = {};
    const solveTo = (e: Effector, p: V3) => {
      const { [e]: _drop, ...rest } = held;
      return Poser.pose(object, { targets: { ...rest, [e]: p }, balance: live.current.balance });
    };
    const h = new PoseHandles(view, object, {
      start: (e) => {
        live.current.holding?.(true);
        // The pinned effectors are held exactly where they were when the drag began, so they never creep.
        const rig = poseRigOf(object);
        held = {};
        if ("error" in rig) return;
        object.updateMatrixWorld(true);
        for (const x of EFFECTORS) {
          if (x === e || live.current.pins[x] !== true || rig.sk.roles[x] === undefined) continue;
          const w = rig.objects[rig.sk.roles[x]!]!.matrixWorld.elements;
          held[x] = [w[12]!, w[13]!, w[14]!];
        }
      },
      move: (e, p) => void solveTo(e, p),
      release: (e, p) => {
        live.current.holding?.(false);
        const r = solveTo(e, p);
        if (!r.ok) return live.current.say(r.error);
        live.current.say(r.note);
        if (r.pose !== undefined) void write(r.pose);
      },
    });
    handles.current = h;
    h.sync(live.current.pins);
    return () => {
      h.dispose();
      handles.current = undefined;
    };
  }, [view, object, posable]);
  useEffect(() => { handles.current?.sync(pins); }, [pins]);
  // The bar going away mid-drag (Pose mode closed, the node removed) never sends the release: the hold is let go here, or the
  // document's pose would stop applying to that figure.
  useEffect(() => () => live.current.holding?.(false), []);

  if (node === undefined) return <section className="moss-scene__edit" role="group" aria-label={P.bar}><p className="moss-scene__hint-inline">{P.pick}</p></section>;
  if (object === undefined) return <section className="moss-scene__edit" role="group" aria-label={P.bar}><p className="moss-scene__hint-inline">{node.kind.type === "model" ? P.loading : P.pick}</p></section>;

  if (!posable) {
    return (
      <section className="moss-scene__edit" role="group" aria-label={P.bar}>
        <div className="moss-scene__bar">
          {canRig ? (
            <>
              <button type="button" title={P.rigTitle} disabled={busy} onClick={() => {
                setBusy(true);
                void ctx.rig().finally(() => setBusy(false));
              }}><MossIcon name="rig" />{busy ? P.rigging : P.rig}</button>
              <span className="moss-scene__hint-inline">{P.canRig}</span>
            </>
          ) : <span className="moss-scene__hint-inline">{P.nothing(why ?? "")}</span>}
        </div>
      </section>
    );
  }

  const settle = async () => {
    const r = Poser.pose(object, { settle: true, pins, balance });
    handles.current?.sync(pins);
    if (!r.ok) return ctx.say(r.error);
    ctx.say(r.note);
    if (r.pose !== undefined) await write(r.pose);
  };
  const reset = async () => {
    const r = Poser.reset(object);
    handles.current?.sync(pins);
    if (!r.ok) return ctx.say(r.error);
    ctx.say(r.note);
    await write(null);
  };

  return (
    <section className="moss-scene__edit moss-scene__pose" role="group" aria-label={P.bar}>
      <div className="moss-scene__bar">
        <span role="group" aria-label={P.pins} className="moss-scene__modes">
          {roles.map((e) => (
            <button key={e} type="button" aria-pressed={pins[e] === true} onClick={() => setPins((p) => ({ ...p, [e]: !(p[e] === true) }))}>
              <MossIcon name={pins[e] ? "pin" : "unpin"} size={14} />{P.pin(P.effectors[e])}
            </button>
          ))}
        </span>
        <button type="button" title={P.balanceTitle} aria-pressed={balance} onClick={() => setBalance((b) => !b)}><MossIcon name="balance" />{P.balance}</button>
        <button type="button" title={P.settleTitle} onClick={() => void settle()}><MossIcon name="settle" />{P.settle}</button>
        <button type="button" title={P.resetTitle} onClick={() => void reset()}><MossIcon name="restore" />{P.reset}</button>
        {view !== undefined ? <span className="moss-scene__hint-inline">{P.hint}</span> : null}
      </div>
    </section>
  );
}
