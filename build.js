const fs = require('fs');
const path = require('path');

const root = __dirname;
const out = path.join(root, 'dist', 'server');
fs.mkdirSync(out, { recursive: true });

const assets = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/game.css': { file: 'game.css', type: 'text/css; charset=utf-8' },
  '/game.js': { file: 'game.js', type: 'text/javascript; charset=utf-8' }
};

const files = Object.fromEntries(Object.entries(assets).map(([route, asset]) => [
  route,
  { body: fs.readFileSync(path.join(root, asset.file), 'utf8'), type: asset.type }
]));

const worker = `const files = ${JSON.stringify(files)};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const asset = files[url.pathname] || files['/'];
    const headers = new Headers({
      'content-type': asset.type,
      'cache-control': url.pathname === '/' || url.pathname === '/index.html' ? 'no-cache' : 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin'
    });
    return new Response(request.method === 'HEAD' ? null : asset.body, { status: 200, headers });
  }
};
`;

fs.writeFileSync(path.join(out, 'index.js'), worker, 'utf8');
console.log(`Built ${Object.keys(files).length} routes to dist/server/index.js`);
