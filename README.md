# Great Projector

A 2D platformer that turns out to be the screen of a camera in a 3D room. See [DESIGN.md](DESIGN.md).

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/
```

**Controls** — 2D: ←/→ (or A/D) move, ↑ (or W/Z) jump. 3D: WASD walk, click then mouse to look.
SPACE switches between them (from level 1-2 on).

**Debug** — keys **9** / **0** skip to the next / previous level. `?room=2&level=1` starts at a
level; `&pose=x,z,yawDeg,pitchDeg` sets the view; `&3d` starts unfocused; `&draft` plays the
level editor's unsaved draft.

## Level editor

Open **http://localhost:5173/editor.html** while `npm run dev` is running. All rooms and levels
live in [src/levels.json](src/levels.json); **Save** (Ctrl+S) writes that file directly, so your
edits become the real levels (commit them like any other change). On the deployed site the editor
can't write files — use Download JSON / Load JSON… instead. Unsaved work is kept in the browser
as a draft and offered back next time.

- **3D view** — *Eye view* is exactly what the device sees (dashed frame = the capture area):
  right-drag to look, WASD to walk. *Overview* orbits the room (V toggles). Click an object to
  select it; drag the gizmo to move (G) or resize (R). Snap rounds to 5 cm.
- **Device layer** (right) — the live 2D projection from the current view. Draw device-fixed
  shapes with *+ Solid / + Hazard / + Goal*, drag to move, drag edges to resize, Delete to remove.
  Drag the orange marker to move the level's start. The line below says whether the start would be
  accepted from this view.
- **Objects** — box, paint (on the wall you're facing), glass, and **no-walk zones** (a slightly
  raised floor area the player can't walk onto). Any object except no-walk zones can be limited to a
  single level with *Exists in*.
- **▶ Play from this view** opens the game on the current level and view using your draft.
- Undo/redo: Ctrl+Z / Ctrl+Y. Duplicate: Ctrl+D.

Pushing to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`
(once, in the repo settings: Pages → Source → "GitHub Actions").
