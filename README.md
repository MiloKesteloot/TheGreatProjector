# Great Projector

A 2D platformer that turns out to be the screen of a camera in a 3D room. See [DESIGN.md](DESIGN.md).

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/
```

**Controls** — 2D: ←/→ (or A/D) move, ↑ (or W/Z) jump. 3D: WASD walk, click then mouse to look.
SPACE switches between them (from level 1-2 on).

**Debug URLs** — `?room=2&level=1` starts at a level; add `&3d` to start unfocused and
`&pose=x,z,yawDeg,pitchDeg` to set the camera.

Pushing to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`
(once, in the repo settings: Pages → Source → "GitHub Actions").
