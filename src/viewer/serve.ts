import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MemoryGraph } from '../model.js';

const require = createRequire(import.meta.url);
const asset = (name: string) => readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), 'utf8');
// the package exports only its module entry; the browser bundle sits next to it
const library = () => readFileSync(join(dirname(require.resolve('force-graph')), 'force-graph.min.js'), 'utf8');

// </script> inside a label would end the inline script early
const inlineJson = (g: MemoryGraph) => JSON.stringify(g).replace(/</g, '\\u003c');

export function exportHtml(graph: MemoryGraph, file: string) {
  const html = asset('index.html')
    .replace('<script src="force-graph.js"></script>', () => `<script>${library()}</script>`)
    .replace('<!--DATA-->', () => `<script>window.__GRAPH__ = ${inlineJson(graph)};</script>`)
    .replace('<script src="app.js"></script>', () => `<script>${asset('app.js')}</script>`);
  writeFileSync(file, html);
}

export function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsHide: true })
      .on('error', () => {})
      .unref();
  } catch {}
}

// only on localhost: the graph holds file paths and author names, it shouldn't be reachable from the network
export function serve(graph: MemoryGraph, port: number): Promise<string> {
  const files: Record<string, [string, () => string]> = {
    '/': ['text/html', () => asset('index.html')],
    '/app.js': ['text/javascript', () => asset('app.js')],
    '/force-graph.js': ['text/javascript', library],
    '/graph.json': ['application/json', () => JSON.stringify(graph)],
  };
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const hit = files[path];
    if (!hit) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': `${hit[0]}; charset=utf-8`, 'cache-control': 'no-store' }).end(hit[1]());
  });
  return new Promise((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      // the port is taken: any free one will do
      if (err.code === 'EADDRINUSE' && port !== 0) server.listen(0, '127.0.0.1');
      else reject(err);
    });
    server.once('listening', () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : port}/`);
    });
    server.listen(port, '127.0.0.1');
  });
}
