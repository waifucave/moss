# MOSS on the menu bar

MOSS draws its own 18 pt circular template with a filled variant for attention. Code and its background host share their existing tray ownership rule. Both use a down chevron of the same size while open.

The system draws the surface and its edge. On macOS the window is a nonactivating panel with active popover vibrancy, a transparent page and system corners. On supported Windows builds the backing is acrylic. A solid surface is used where neither material is available. The outer panel, composer wrapper and tip add no fill, bevel or shadow. Only the name, controls and key caps have local contrast. The system controls the blur and radius. No desktop image is captured.

The native frame and opacity follow one spring. A small click-through transparent window carries only the glyph, so it can start over the menu bar without stretching the material across it. Its centre interpolates in desktop points between the tray rectangle and the face in the clamped panel. The window is 18 to 34 points square. The same progress runs backwards on close. A separate window costs an extra sandboxed renderer while the panel is open and one bounds and opacity update per tick during travel. It hides at rest, has no preload or animation loop and is destroyed with the panel. Reduced motion skips that window and fades at the final bounds.

The pictures runner samples the same masks and coordinates. Its busy test pattern uses Chromium backdrop blur for contrast inspection only. The runner does not verify the native compositor, desktop placement or live timing.

See [Apple status items](https://developer.apple.com/documentation/appkit/nsstatusitem), [panels](https://developer.apple.com/documentation/appkit/nswindow/stylemask-swift.struct/nonactivatingpanel), [popover guidance](https://developer.apple.com/design/human-interface-guidelines/popovers) and [Electron window options](https://www.electronjs.org/docs/latest/api/base-window).
