// Builds a single self-contained HTML file of the editor (dist/open-360.html), like the
// original proof of concept's build.py. Useful for testing in Chrome or Edge without
// Electron, or for putting the editor on a website. The desktop app doesn't need this:
// it loads engine/index.html and its scripts directly.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const engine = join(root, 'engine');
let html = readFileSync(join(engine, 'index.html'), 'utf8');

const block = /<!--ENGINE-SCRIPTS-->([\s\S]*?)<!--\/ENGINE-SCRIPTS-->/;
const m = html.match(block);
if (!m) throw new Error('engine/index.html is missing the <!--ENGINE-SCRIPTS--> block');
const files = [...m[1].matchAll(/<script src="([^"]+)"><\/script>/g)].map(x => x[1]);
const js = files.map(f => `// ---- ${f} ----\n` + readFileSync(join(engine, f), 'utf8')).join('\n');
html = html.replace(block, () => '<script>\n' + js.replace(/<\/script/gi, '<\\/script') + '\n</script>');

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'open-360.html'), html);
console.log(`dist/open-360.html: ${files.length} scripts, ${(html.length / 1024).toFixed(0)} KB`);
