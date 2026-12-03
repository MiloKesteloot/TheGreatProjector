# Great Projector

A 2D platformer that turns out to be the screen of a camera in a 3D room. See [DESIGN.md](DESIGN.md).

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/
```

**Controls** — 2D: ←/→ (or A/D) move, ↑ (or W/Z) jump. 3D: WASD walk, mouse to look.
Left click (or Enter) switches between them (from level 1-2 on). Esc pauses.

**Debug** — keys **9** / **0** skip to the next / previous level. `?room=2&level=1` starts at a
level; `&pose=x,z,yawDeg,pitchDeg` sets the view; `&3d` starts unfocused; `&draft` plays the
level editor's unsaved draft.

## Level editor

Open **http://localhost:5173/editor.html** while `npm run dev` is running. All rooms and levels
live in [src/levels.json](src/levels.json); **Save** (Ctrl+S) writes that file directly, so your
edits become the real levels (commit them like any other change). On the deployed site the editor
can't write files — use Download JSON / Load JSON… instead. Unsaved work is kept in the browser
as a draft and offered back next time.

- **Top bar** — pick the room (⋯ for new / duplicate / rename / delete), switch levels with the
  tabs (+ adds one, ⋯ for more; click the active tab to see its settings), undo/redo, save, and
  ▶ Play (from your current view; ▾ for other ways to play).
- **3D view** — *Eye view* is exactly what the device sees (dashed frame = the capture area):
  drag to look, WASD to walk. *Overview* orbits the room; double-click the floor to stand there
  (V toggles). Click to select — near misses count. G / R / F switch the gizmo between move,
  scale and *faces* (drag one face; the opposite one stays put). With *Snap* on, dragged things
  snap to nearby faces of other objects and the walls (hold Alt to drag freely).
  *+ Add* places a box, paint, glass pane or no-walk zone where you're looking. With *Ghosts* on,
  the room's other levels show faintly — their objects in 3D, their device shapes and starts on
  the device screen — and you can snap to them, to keep things identical across levels.
- **Device screen** (right) — the live 2D projection from the current view. Draw device-fixed
  shapes with *+ Solid / + Hazard / + Goal*, drag to move, drag edges to resize. Drag the orange
  marker to move the start; the line below says whether the game would accept it from this view.
  *+ Hint* draws an invisible hint zone: the level's hint text appears (big, centred) when the
  character touches one, or right away if the level has none.
- **Inspector** (below it) — edits whatever is selected; with nothing selected it shows the level
  and room settings (names, hint, room size, entry view). Fields update live as you type, and you
  can drag a field's label sideways to scrub the value.
- Press **?** in the editor for all shortcuts.

Pushing to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`
(once, in the repo settings: Pages → Source → "GitHub Actions").
