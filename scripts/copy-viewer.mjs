// tsc only emits .js from .ts; the page and its script are copied as they are
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('dist/viewer', { recursive: true });
for (const f of ['index.html', 'app.js']) cpSync(`src/viewer/${f}`, `dist/viewer/${f}`);
