# Living bot materials

Pass the record’s optional `face.material` to the SDK’s `FaceCanvas` or `BotFace` inside `face`. Absent or `flat` uses the original kit unchanged. The shared settings entry `bot:<id>.material` changes only that pin through `bot.edit`. Paired phones use their existing settings access. Their direct creation call still accepts only name and model.

For `glow`, trace the kit’s body under its pose transform. Map the unposed bounding box to a unit square (origin at top left, y down). Fill the path once with a clamped, concentric sRGB radial gradient at (0.57, 0.38), radius 0.61, applying the box width and height independently. In SwiftUI or Android Canvas, scale the unit gradient with the box before applying the pose. Keep the kit’s eye paths, clipping and ink. This replaces one solid fill with one gradient fill, with no halo, bitmap or blur.

Use the resolved colour, substituting #F6A217 for named gold before the kit’s sleep fade. For #F6A217 the stops at 0%, 58% and 100% are #DF8210, #F6A217 and #FFCF55. Otherwise take the faded 8-bit sRGB channels and let D be max minus min. For each channel v, the core is 0.88v plus 0.04D on red only, the middle is v, and the rim is v + 0.35(255 − v). Round each result to nearest integer, halves up.

Clay, Glass and Fold use the kit’s own resolved colour, including for gold. In the same unit box, Clay uses a matte radial light above and left of centre with a faint inner shadow. Glass uses a translucent vertical fill with two reflection bands and a bright inner rim. Both edges follow the body path, clipped inside it. Fold uses two solid fills separated by the line x + y = 1.2, darker below the crease. All three leave the eyes untouched. The desktop canvas and animated SVG preview share the recipes in `packages/plugin-sdk/src/ui/faces/materials.ts`.

The shell gallery’s `materials/idle`, `materials/thinking` and `materials/asleep` sheets compare four bodies at 120 and 24 px in each theme. Metal is a gallery study only. The first gallery leg logs the median time per animated frame for each selectable material at both sizes.

The neutral colour (`ink`) is #141414 with #F6F4EE eyes on a light surface and #FAFAFA with the usual #1B1D2B eyes on a dark one; every material shades whichever of the two is showing. A custom colour whose three channels are all at least #E0 or all at most #33 is drawn as it, and stays saved as it was. A name never draws it. A picture that can't know the appearance takes the light one.
