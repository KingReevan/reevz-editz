// Runs cargo inside src-tauri (`npm test` runs `cargo test`) with the fixes in env.mjs.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { root, rustEnv } from './env.mjs';

const result = spawnSync('cargo', process.argv.slice(2), {
  cwd: join(root, 'src-tauri'),
  env: rustEnv(),
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(result.status ?? 1);
