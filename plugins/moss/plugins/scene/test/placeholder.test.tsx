import { expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { ModelPreview, ScenePanel } from "../client";

test("the skeleton's two components draw a plain 3D box", () => {
  const a = render(<ScenePanel app="moss" session="s1" />);
  expect(a.getByTestId("scene-panel").textContent).toBe("3D");
  a.unmount();
  const b = render(<ModelPreview path="home/Mac/x.glb" mediaType="model/gltf-binary" />);
  expect(b.getByTestId("model-preview").textContent).toBe("3D");
});
