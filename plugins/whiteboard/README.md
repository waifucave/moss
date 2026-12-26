# Whiteboard

In MOSS Code choose Whiteboard in the panel, open a .whiteboard file in Files, or make one from the Library. Select a tool, then click or drag on the board. Double-click to label a shape. Shift-click or drag a selection to group or align objects. Select Arrow, then its two objects. A frame moves what it surrounds. Scroll to pan, pinch or use the zoom buttons to zoom. The percentage fits the drawing. The name's menu saves a copy or exports the board as SVG or PNG.

Use Tab and Enter to choose tools and select objects. Shift adds to a selection. Enter over a selected object edits it, Shift-Enter adds a line, and Escape cancels. Arrow keys move the selection, with Shift for larger steps. Use Cmd or Ctrl with S to save, G to group, Shift-G to ungroup, Z to undo and Shift-Z to redo. The question mark shows the basics. Tool shortcuts are on hover.

## File format

A .whiteboard is UTF-8 JSON with version 1, items and arrows. No external images, session ids or screen coordinates are needed. Both arrays can be empty. An example follows.

```json
{
  "version": 1,
  "items": [
    { "id": "a", "kind": "note", "text": "Draft", "color": "lemon", "x": 0, "y": 0, "w": 160, "h": 140 },
    { "id": "b", "kind": "rect", "text": "Read", "x": 240, "y": 30, "w": 160, "h": 80 }
  ],
  "arrows": [{ "id": "c", "from": "a", "to": "b" }]
}
```

Every id is a unique nonempty string. Each item has a kind, its top left x and y in points (negative values allowed), positive width w and height h. The kinds are note, rect, ellipse, diamond, text, frame, image and pen. A label (text), group id (group) and color (paper, lemon, rose, mint, lilac or apricot) are optional. A pen has points, an array of {x,y} offsets from its top left. An image has image, a PNG or JPEG base64 data URL. An arrow joins two item ids and can have text. Frames are drawn behind arrows, then other items in array order. The viewport and selection stay local.

The on-demand tools in host/instructions.md work on the session's open document or on a file without a window. An open pick is read-only and Save asks for a destination. A changed document on disk must be reopened or saved as a copy. SVG keeps the board's scale. PNG uses up to two pixels per point and 4096 pixels on its longest side.

PNG rendering uses the repository's existing unmodified [resvg-js 2.6.2 source](https://github.com/yisibl/resvg-js/tree/v2.6.2), distributed under [MPL 2.0](LICENSES/resvg-js.txt). The native module ships with the host for the target system. No network is needed.
