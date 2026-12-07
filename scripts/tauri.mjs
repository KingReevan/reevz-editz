// Runs the Tauri command-line tool (`npm run dev`, `npm run build`) with the fixes in env.mjs.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { root, rustEnv } from './env.mjs';

const cli = join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: root,
  env: rustEnv(),
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
