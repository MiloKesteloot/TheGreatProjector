# Great Projector — Design

## Premise
You start in what looks like a minimal 2D platformer (white background, black ground, purple goal).
Level 1 is easy. Level 2 is clearly impossible, and the game prompts **"Click to unfocus"** —
the view pulls back and reveals you were looking through the screen of a handheld device in a 3D room.
The platforms were things in the room. Changing where you stand and look changes the 2D level.

## Projection (the core mechanic)
- The 2D level is an exact **geometric** projection of the 3D room through the device camera
  (fixed vertical FOV 60°, fixed 4:3 aspect, no roll, no zoom).
- Every surface is a convex planar polygon. Each is projected, clipped to the view frustum, and
  hidden-surface removal is done analytically (each polygon minus the projections of the polygons in
  front of it). A platform half hidden behind a pillar becomes exactly half a platform.
- White surfaces occlude but are not solid. Other non-meaningful colors are ignored.
- **Colors:** black = solid, red = hazard (death), purple = goal. Everything else = nothing.
- **3D objects count**, not just wall art.
- **Coloured glass** tints everything behind it, mixing like paint primaries:
  | glass/paint in view | result |
  |---|---|
  | red | red → hazard |
  | blue, yellow, orange (R+Y), green (B+Y) | harmless |
  | red + blue | purple → goal |
  | red + blue + yellow | black → solid |
  | black behind anything | stays black |
  Red paint counts as R, purple paint counts as R+B.
- Any world object can be tagged to a single level; it only exists during that level.
- **No-walk zones**: slightly raised floor areas the player can't walk onto, used to keep the
  player away from viewpoints that would trivialise a puzzle.

## 2D mode
- Crisp vector rendering in a fixed 4:3 frame (letterboxed).
- Controls: ←/→ or A/D move, ↑/W/Z jump.
- The character and the **device layer** are stuck to the device screen, not the world.
- The 2D attempt is **fully reset** every time you go to 3D. Focusing always starts the character
  fresh at the level's start position — you must find one view that works start-to-finish.
- Death (fall off the bottom, touch red) → character back to start; camera unchanged.

## Focusing (3D → 2D)
- If the character's start overlaps solid by **≤ 10%** of its area, it's pushed out during the zoom-in.
- More than 10%, or touching red at the start → refused: the device and character flash red.
- Starting on a goal wins immediately.

## 3D mode
- First person, WASD + mouse look (pointer lock). Fixed eye height — no jump, no crouch.
- You hold the device in the lower right; its screen shows the live 2D projection (including the
  character at its start position), so you know what you'll get. A faint frame shows the captured area.
- Left click (or Enter) toggles modes. Unfocus is unlocked from level 2 onward.

## Levels and rooms
- A **room** is a 3D space with a fixed entry pose.
- A **level** is a device layer: a start position plus optional black/red/purple shapes drawn
  directly on the device (always on top, unaffected by perspective). The goal may be on the device
  or in the world.
- Beating a level inside a room keeps you in 2D at the same view; only the device layer changes.
  Moving to a new room resets the camera to that room's entry pose.

## Tech
- TypeScript + Vite + Three.js; `polygon-clipping` for 2D boolean operations.
- Deployed to GitHub Pages by `.github/workflows/deploy.yml` on push to `main`
  (enable Pages → Source: "GitHub Actions" in repo settings).
- Desktop only for now.
