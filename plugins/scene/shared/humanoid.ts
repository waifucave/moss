// Humanoid roles for a skeleton's bones: which bone is the hips, the left upper arm, the right foot… for a VRM's own humanoid
// list, for the common glTF and Mixamo names (`mixamorig:Hips`, `LeftForeArm`, `thigh_l`, `J_Bip_L_UpperArm`…) and for the
// rig this plugin makes (its bones are named by role). Pure: no renderer, no three.js, so the solver's rows run under bun.

export const HUMANOID_ROLES = [
  "hips", "spine", "chest", "upperChest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
  "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
] as const;
export type Role = (typeof HUMANOID_ROLES)[number];

/** The 19 bones the solver needs and the rig makes (VRM's humanoid core with the shoulders and the chest). */
export const CORE_ROLES: readonly Role[] = [
  "hips", "spine", "chest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot",
  "rightUpperLeg", "rightLowerLeg", "rightFoot",
];

export type RoleMap = Partial<Record<Role, number>>;

/** A bone name's core word (prefix, side and separators taken off) → the role it names, side-less. */
const CORE_WORDS: Readonly<Record<string, string>> = {
  hips: "hips", hip: "hips", pelvis: "hips",
  spine: "spine", spine0: "spine", spine01: "spine", abdomen: "spine",
  chest: "chest", spine1: "chest", spine02: "chest",
  upperchest: "upperChest", spine2: "upperChest", spine03: "upperChest",
  neck: "neck", neck1: "neck", neck01: "neck",
  head: "head",
  shoulder: "Shoulder", clavicle: "Shoulder", collar: "Shoulder", collarbone: "Shoulder",
  arm: "UpperArm", upperarm: "UpperArm", uparm: "UpperArm",
  forearm: "LowerArm", lowerarm: "LowerArm", elbow: "LowerArm",
  hand: "Hand", wrist: "Hand",
  upleg: "UpperLeg", upperleg: "UpperLeg", thigh: "UpperLeg", thighbone: "UpperLeg",
  leg: "LowerLeg", lowerleg: "LowerLeg", calf: "LowerLeg", shin: "LowerLeg", knee: "LowerLeg",
  foot: "Foot", ankle: "Foot",
  toebase: "Toes", toes: "Toes", toe: "Toes", ball: "Toes",
};
/** Prefixes rigs put before every bone's name. */
const PREFIX = /^(?:.*[:|])?(?:mixamorig\d*_?|j_bip_(?:c_)?|bip0?1_?|def[-_]|orig[-_]|b_|bone_|cc_base_)?/i;

/** The role a bone's name gives, or undefined. */
export function roleOfName(raw: string): Role | undefined {
  if ((HUMANOID_ROLES as readonly string[]).includes(raw)) return raw as Role;
  let n = raw.trim().replace(PREFIX, "");
  // The side: a word left/right, or an l/r on its own between separators or at an end (J_Bip_L_UpperArm, thigh_l, UpperArm.L, Bip01 L Thigh).
  let side: "left" | "right" | undefined;
  const word = /(left|right)/i.exec(n);
  if (word !== null) { side = word[1]!.toLowerCase() as "left" | "right"; n = n.replace(word[0], ""); }
  else {
    const letter = /(?:^|[\s._-])([lr])(?=$|[\s._-])/i.exec(n);
    if (letter !== null) { side = letter[1]!.toLowerCase() === "l" ? "left" : "right"; n = n.slice(0, letter.index) + n.slice(letter.index + letter[0].length); }
  }
  const core = n.toLowerCase().replace(/[\s._-]+/g, "");
  const role = CORE_WORDS[core];
  if (role === undefined) return undefined;
  const sided = role[0] === role[0]!.toUpperCase();
  if (sided !== (side !== undefined)) return undefined;
  const out = sided ? `${side}${role}` : role;
  return (HUMANOID_ROLES as readonly string[]).includes(out) ? (out as Role) : undefined;
}

/** Each role's bone (an index into `names`), and the core roles no bone was found for. `vrm` is a VRM's own humanoid list (role →
 *  node name), which wins over the names. The first bone a role's name matches takes it. */
export function mapHumanoid(names: readonly string[], vrm?: Partial<Record<string, string>>): { roles: RoleMap; missing: Role[] } {
  const roles: RoleMap = {};
  if (vrm !== undefined) {
    for (const role of HUMANOID_ROLES) {
      const name = vrm[role];
      if (name === undefined) continue;
      const i = names.indexOf(name);
      if (i >= 0) roles[role] = i;
    }
  }
  names.forEach((name, i) => {
    const role = roleOfName(name);
    if (role !== undefined && roles[role] === undefined && !Object.values(roles).includes(i)) roles[role] = i;
  });
  return { roles, missing: CORE_ROLES.filter((r) => roles[r] === undefined) };
}

/** A VRM's humanoid list from its glTF JSON (VRM 1.0 `VRMC_vrm` or VRM 0.x `VRM`): role → the node's name. */
export function vrmHumanBones(gltf: unknown): Partial<Record<string, string>> {
  const g = (gltf ?? {}) as { nodes?: { name?: string }[]; extensions?: Record<string, unknown> };
  const nameOf = (i: unknown): string | undefined => (typeof i === "number" ? g.nodes?.[i]?.name : undefined);
  const out: Partial<Record<string, string>> = {};
  const v1 = (g.extensions?.VRMC_vrm as { humanoid?: { humanBones?: Record<string, { node?: number }> } } | undefined)?.humanoid?.humanBones;
  if (v1 !== undefined) for (const [role, b] of Object.entries(v1)) { const n = nameOf(b?.node); if (n !== undefined) out[role] = n; }
  const v0 = (g.extensions?.VRM as { humanoid?: { humanBones?: { bone?: string; node?: number }[] } } | undefined)?.humanoid?.humanBones;
  if (Array.isArray(v0)) for (const b of v0) { const n = nameOf(b?.node); if (typeof b?.bone === "string" && n !== undefined) out[b.bone] = n; }
  return out;
}

/** Each role's share of the body's mass (de Leva's tables, the trunk split three ways; a hand's fingers are in the hand). */
export const SEGMENT_MASS: Readonly<Partial<Record<Role, number>>> = {
  hips: 0.142, spine: 0.139, chest: 0.216, neck: 0.012, head: 0.069,
  leftUpperArm: 0.027, rightUpperArm: 0.027, leftLowerArm: 0.016, rightLowerArm: 0.016, leftHand: 0.006, rightHand: 0.006,
  leftUpperLeg: 0.142, rightUpperLeg: 0.142, leftLowerLeg: 0.043, rightLowerLeg: 0.043, leftFoot: 0.014, rightFoot: 0.014,
};
