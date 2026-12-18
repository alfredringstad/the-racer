// The game's own Vite dev server (vite.config.ts), write-guarded for verification. Started by `racer.mjs start`; not meant to be run by hand.
//   node server.mjs <repo root> <run dir> <port>
// Every POST to /__editor/* is answered here, so a run can never append to data/flags or data/edits or rebuild the map.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';

const [root, runDir, port] = process.argv.slice(2);
// A fresh bake is still served, but this server never starts a background bake (vite.config.ts): a verification drive or an audit
// render must not share the machine with one, and the bake itself runs on this server.
process.env.RACER_BAKE = 'off';

const guard = {
  name: 'verify-write-guard',
  enforce: 'pre', // its middleware must sit in front of the one in vite.config.ts
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const path = (req.url ?? '').split('?')[0];
      const json = (code, body) => {
        res.statusCode = code;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (path === '/__verify') return json(200, { runDir, root, pid: process.pid });
      if (!path.startsWith('/__editor/') || req.method === 'GET') return next();
      if (path !== '/__editor/flag') return json(403, { error: 'writes are blocked in a verification run' });
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => {
        const { flag, png } = JSON.parse(data);
        appendFileSync(join(runDir, 'flags.jsonl'), JSON.stringify(flag) + '\n');
        if (png && /^[\w-]+$/.test(flag.id)) writeFileSync(join(runDir, `${flag.id}.png`), Buffer.from(png.split(',')[1], 'base64'));
        json(200, { n: 0 });
      });
    });
  },
};

const server = await createServer({
  root,
  configFile: join(root, 'vite.config.ts'),
  cacheDir: join(runDir, 'vite-cache'), // not node_modules/.vite: the user's own dev server uses that one
  // No hot reload: a source edit must not restart the page in the middle of a drive. `racer.mjs reload` picks up edits.
  server: { host: '127.0.0.1', port: Number(port), strictPort: true, open: false, hmr: false },
  plugins: [guard],
});
await server.listen();
console.log(`ready on ${port}`);
