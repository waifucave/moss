# Where each picture comes from

Every picture is of the real apps, rendered from source with sample data only: the README's world (`README_BOTS` in
`apps/moss/test/fake-engine/fixtures.ts`, the small shop in `plugins/moss/plugins/shell/gallery/screens.tsx`), with the environments
"Studio" and "Laptop". None comes from anyone's own home. All are drawn at double pixels, light and dark, on a GitHub Mac. The build
leaves this file out of the site.

| File | From |
| :- | :- |
| `moss-window-*`, `moss-window-narrow-*` | MOSS's render script (`apps/moss/scripts/render.ts`), the scene `site-window`: the README's conversation, 1280 by 820 and 760 by 820 |
| `moss-card-*` | the scene `site-card` at 760 by 820, cut to the card in the message box's place |
| `moss-plugins-*` | the scene `site-plugins`, MOSS's Plugins page cut to "Add a plugin" and the first plugin's tools |
| `moss-setup-*`, `moss-setup-narrow-*`, `moss-setup-model-*`, `moss-setup-model-narrow-*` | the scenes `site-setup-provider` and `site-setup-model`, the setup guide's first two steps |
| `moss-code-window-*` | the shell's gallery, `screen/readme`: the README's picture of MOSS Code, 1280 by 800 |
| `moss-code-canvas-*` | the shell's gallery, `screen/site-canvas`: the start page with the same sessions |
| `moss-code-window-narrow-*`, `moss-code-canvas-narrow-*` | those two, cut to the conversation (from 532,0, 1016 by 1604 pixels) and to four blocks (from 660,130, 1180 by 740) |

`apps/moss/scripts/render.ts` also reads `moss-code-canvas-dark.png`, as the sample screen of another environment.

## To shoot again

The workflow `pictures.yml`, on the branch:

* `scenes=site-` draws MOSS's; `systems=others` with it draws them on Linux and Windows, for a quick look first.
* `readme_code=true` draws MOSS Code's two (and the README's); `systems=others` with it on Linux.
* `systems=site`, `scenes=site-pages` draws the site's own pages with the pictures in them.

The pictures are printed in the job's log (its format is in the workflow's head).
