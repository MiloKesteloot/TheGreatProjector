import { defineConfig, type Plugin } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';

/** Version = number of commits, so it goes up with every push/deploy. */
function appVersion(): string {
  try {
    return execSync('git rev-list --count HEAD').toString().trim();
  } catch {
    return '?';
  }
}

const LEVELS = resolve(__dirname, 'src/levels.json');

/** Dev-only endpoint the level editor uses to read and save src/levels.json. */
function levelFile(): Plugin {
  // What the editor last wrote: that change must not reload the page (it would throw away the
  // editor's view and state). Editing the file by hand still reloads as usual.
  let lastSaved: string | null = null;
  return {
    name: 'level-file',
    handleHotUpdate(ctx) {
      if (resolve(ctx.file) !== LEVELS || lastSaved === null) return;
      try {
        if (readFileSync(LEVELS, 'utf8') === lastSaved) return [];
      } catch {
        /* fall through to a normal update */
      }
    },
    configureServer(server) {
      server.middlewares.use('/__levels', (req, res) => {
        if (req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json');
          res.end(readFileSync(LEVELS, 'utf8'));
          return;
        }
        if (req.method === 'POST') {
          let body = '';
          req.on('data', (c) => (body += c));
          req.on('end', () => {
            try {
              const data = JSON.parse(body);
              if (data?.version !== 1 || !Array.isArray(data.rooms)) throw new Error('not level data');
              lastSaved = body.endsWith('\n') ? body : body + '\n';
              writeFileSync(LEVELS, lastSaved);
              res.end('ok');
            } catch (e) {
              res.statusCode = 400;
              res.end(String(e));
            }
          });
          return;
        }
        res.statusCode = 405;
        res.end();
      });
    },
  };
}

// Relative base so the built site works at any GitHub Pages path
// (e.g. https://<user>.github.io/GreatProjector/).
export default defineConfig({
  base: './',
  plugins: [levelFile()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion()),
  },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        editor: resolve(__dirname, 'editor.html'),
      },
    },
  },
});
