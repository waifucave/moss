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

/** Each role's bone (an index into `names`), and the core roles no bone was found for. `vrm` is a VRM's own humanoid list (role →
 *  node name), which wins over the names. */
export function mapHumanoid(_names: readonly string[], _vrm?: Partial<Record<string, string>>): { roles: RoleMap; missing: Role[] } {
  throw new Error("mapHumanoid is not built yet");
}

/** A VRM's humanoid list from its glTF JSON (VRM 1.0 `VRMC_vrm` or VRM 0.x `VRM`): role → the node's name. */
export function vrmHumanBones(_gltf: unknown): Partial<Record<string, string>> {
  throw new Error("vrmHumanBones is not built yet");
}
