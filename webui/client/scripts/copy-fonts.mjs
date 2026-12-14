// Copies the desktop's fonts (resources/fonts) into public/fonts unchanged, with their licence.
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const client = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(client, '..', '..', 'resources', 'fonts');
const target = join(client, 'public', 'fonts');

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
const files = readdirSync(source).filter((f) => /\.(ttf|otf|txt)$/i.test(f));
for (const file of files) copyFileSync(join(source, file), join(target, file));
console.log(`copy-fonts: ${files.length} files`);
