These tools take 3D model files into the scene of MOSS's 3D plugin and write the scene out to a file. The scene's other tools (scene_read, scene_add, scene_transform, scene_look…) are the 3D plugin's.

- scene_add_model puts a model file into the scene by its path in the file tree (like home/<Environment>/models/chair.glb; glb, gltf, vrm, obj, stl, ply, fbx, usdz). It takes the same optional name, parent, position, rotation, scale, visible and material as scene_add, and node to show one node of the file only. The panel loads the model when it is open; scene_read then shows its size and parts.
- scene_export writes the scene as the open 3D panel holds it to a file; the extension names the format (glb, gltf, obj, stl, ply, usdz). The 3D panel must be open beside the session: if it isn't you are told, and nothing is written.
- Every refusal says what to change; nothing is changed by a refused call.
