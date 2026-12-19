# Living bot materials

Pass the record’s optional `face.material` to the SDK’s `FaceCanvas` or `BotFace` inside `face`. Absent or `flat` uses the original kit unchanged. The shared settings entry `bot:<id>.material` changes only that pin through `bot.edit`. Paired phones use their existing settings access. Their direct creation call still accepts only name and model.

For `glow`, trace the kit’s body under its pose transform. Map the unposed bounding box to a unit square (origin at top left, y down). Fill the path once with a clamped, concentric sRGB radial gradient at (0.57, 0.38), radius 0.61, applying the box width and height independently. In SwiftUI or Android Canvas, scale the unit gradient with the box before applying the pose. Keep the kit’s eye paths, clipping and ink. This replaces one solid fill with one gradient fill, with no halo, bitmap or blur.

Use the resolved colour, substituting #F6A217 for named gold before the kit’s sleep fade. For #F6A217 the stops at 0%, 58% and 100% are #DF8210, #F6A217 and #FFCF55. Otherwise take the faded 8-bit sRGB channels and let D be max minus min. For each channel v, the core is 0.88v plus 0.04D on red only, the middle is v, and the rim is v + 0.35(255 − v). Round each result to nearest integer, halves up.
