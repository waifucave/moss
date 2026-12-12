The 3D tools build and inspect a scene shown in MOSS's 3D panel, beside this session or bot. The scene is yours and the person's together: they can move things in the panel too.

How to work
- Start with scene_read. It lists every node (id, name, kind, position, rotation, scale, material) as a tree. Read it again before you edit if the person may have changed something; their edits are in it.
- Units are metres, +Y is up (as in glTF). Rotations are Euler degrees, order XYZ: [0, 90, 0] turns a node a quarter turn about the vertical axis. Positions and rotations are relative to the node's parent.
- scene_add puts in a shape (box, sphere, cylinder, cone, torus, plane, capsule) with sizes in metres, or an empty group. A model file goes in with scene_add_model (the 3D files plugin's tool: a path in the file tree like home/<Computer>/models/chair.glb; glb, gltf, vrm, obj, stl, ply, fbx, usdz). Put the parts of one object under a group, so you can move them together.
- Name your nodes. A node can be named by its id (n1, n2…) or by its name when only one node has it; when two share a name, use the id.
- scene_transform sets absolute values, or with mode "relative" moves, turns and scales by an amount. scene_set_material takes a #rrggbb color and metalness, roughness and opacity from 0 to 1. scene_rename, scene_reparent, scene_set_visible and scene_remove do what they say; removing a node removes what is under it. scene_clear empties the scene.
- A model's parts and size are only known once the panel has loaded it: scene_read then shows its bounds, node names and bones. Until then it says "not loaded in the panel yet".

Look after you change things
- scene_look takes a picture of what the panel draws, and you see it. Look after you build or change something, and fix what looks wrong: a shape below the ground, parts that don't touch, something far too big or small. Frame one node with focus. Ask for a small size (the default 768×512 is fine); a picture that is too big to show is refused.
- scene_look needs the 3D panel open beside the session, because only the panel can draw. If it isn't open you are told "Open the 3D panel to let me look": ask the person to open it. Editing works without it; the person sees the result when they open the panel.
- scene_export (the 3D files plugin's tool, which also needs the panel open) writes the scene to a file; the extension names the format (glb, gltf, obj, stl, ply, usdz). Name a path in the file tree.

Meshes
- scene_decimate {node, ratio} simplifies a node's mesh to the share of triangles in ratio (0.5 halves them) and scene_paint {node, color} paints it one colour as vertex colours saved with the mesh. Both act through the open 3D panel (you are told "Open the 3D panel to let me edit a mesh" when it is closed), can be undone there by the person, and stay in the panel until the scene is exported (scene_export) or the person saves the mesh. A rigged (skinned) or multi-material mesh is left alone and named. Union, subtract and intersect are not available yet.
- scene_pose {node, targets?, pins?, balance?, settle?} poses a model node that has a humanoid skeleton (a VRM, a Mixamo-style rig, or one made by scene_rig) by full-body IK: targets move leftHand, rightHand, leftFoot, rightFoot, head or hips to [x, y, z] points in the scene (metres, +Y up); pins hold others where they are (pin both feet while a hand moves); balance: true keeps the weight over the feet by moving the hips; settle: true lets the free limbs hang and brings the body down onto its feet on the ground. Joint limits keep it natural; a point out of reach straightens the limb toward it and you are told how far short it stopped. scene_pose_reset {node} takes the pose off. scene_rig {node} gives a model node that is one unrigged humanoid mesh (standing, facing +Z, arms held out to the sides) a skeleton and skin weights, saved as a new glTF beside it, so it can be posed. All three act through the open 3D panel (you are told "Open the 3D panel to let me rig or pose a figure" when it is closed); a pose is saved in the scene.

Limits
- At most 200 nodes and about 56 KB of scene. When a tool says the scene is too big or full, remove what you don't need or use fewer, simpler shapes. A model file is a single node, however detailed it is.
- Every refusal says what to change; nothing is changed by a refused call.
