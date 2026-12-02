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
  return {
    name: 'level-file',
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
              writeFileSync(LEVELS, body.endsWith('\n') ? body : body + '\n');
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
