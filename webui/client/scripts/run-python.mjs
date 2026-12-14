// Runs a Python script with whichever interpreter this machine has, so the npm
// scripts that call the generators in webui/tools work on Windows too.
import { spawnSync } from 'node:child_process';

const candidates = process.platform === 'win32' ? ['py', 'python', 'python3'] : ['python3', 'python'];
for (const python of candidates) {
  const result = spawnSync(python, process.argv.slice(2), { stdio: 'inherit' });
  if (result.error?.code === 'ENOENT') continue;
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
console.error(`run-python: none of ${candidates.join(', ')} found`);
process.exit(1);
