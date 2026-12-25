# Line Call Club — Banked L design study

Open [the interactive proof](index.html) in a browser. Select an iPhone palette, compare with the existing ring, switch the app appearance, and choose a navy or transparent favicon. Use 100% browser zoom to compare sizes. Narrow screens show the player page automatically. The screen layouts are representative excerpts with fictional data. The iPhone mask and wallpaper are mockups.

[The enamel study](enamel-study.png) is a generated product visualization based on the supplied Chamonix photo. [The string test](strings.html) simulates a shifted stencil and two string spacings. The stencil shapes are scaled to comparable widths.

## In the app

The Chamonix version ships as the app icon and favicon, and the one-color small drawing sits beside the wordmark. The `app` folder has the SVGs we drew for it. To change an icon, edit its source, export it again at the same size and check it at 16 pixels.

| File | Source | Where it shows |
| --- | --- | --- |
| `src/app/favicon.ico` (16, 32 and 48) | `app/favicon-16.svg`, `app/favicon-32.svg`, `app/favicon-48.svg` | Browser tabs and bookmarks |
| `src/app/apple-icon.png` | `chamonix.svg` | iPhone and iPad Home Screens, which round the corners themselves |
| `public/icon-192.png`, `public/icon-512.png` | `app/rounded.svg` | Installed apps on desktops |
| `public/icon-maskable-512.png` | `app/maskable.svg` | Android, which cuts it to a circle or another shape. Keep the mark inside the middle 80% |
| `src/components/logo.tsx` | `black-small.svg` | Beside the wordmark |

## Files in the study

- Chamonix is the navy, vermilion, ivory and yellow version. The icon uses the app's seamPath at AT_REST. The six app icon families include full-bleed SVG and square PNGs from 60 through 1024 pixels. Use the 180px version for an iPhone touch-icon trial.
- The small black and white silhouettes have more space between the stripes. Their SVGs are drawn for 12–20 pixels. The regular marks use the original Banked L drawing.
- The navy favicon is chamonix.ico. Its three PNG frames are 16, 32 and 48 pixels. The badge files include other sizes. The seam returns at 48 pixels. The transparent alternative is favicon.ico, with reverse artwork for dark backgrounds.
- The comparisons folder contains supplied Flying LC and Service T samples. Those marks use the original handoff geometry. The small proof uses the handoff's separate one-color, icon and favicon versions.

The type proof embeds Fraunces and Public Sans. The latter is copyright The Public Sans Project Authors. Both use the SIL Open Font License in font-license.txt.
