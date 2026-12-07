// Shared by scripts/tauri.mjs and scripts/cargo.mjs. Builds the environment for a Rust command
// with two fixes applied, so `npm run dev` works as is:
//
//  1. Rust installed by rustup lives in ~/.cargo/bin. If that folder is not on PATH, it is added
//     for this run.
//  2. This project sits in OneDrive. The several gigabytes of Rust build output go to a folder
//     outside it instead of being uploaded.
//
// Neither fix changes anything on your system; they only apply to the command being run.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = dirname(dirname(fileURLToPath(import.meta.url)));

export function rustEnv() {
  const env = { ...process.env };
  // Windows names the variable "Path"; find it whatever its capitalisation.
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';

  const onPath = (env[pathKey] ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, exe)));
  if (!onPath) {
    const cargoBin = join(homedir(), '.cargo', 'bin');
    if (!existsSync(join(cargoBin, exe))) {
      console.error('Rust is not installed. Get it from https://rustup.rs, then run this again.');
      process.exit(1);
    }
    env[pathKey] = cargoBin + delimiter + (env[pathKey] ?? '');
  }

  if (!env.CARGO_TARGET_DIR && /onedrive|dropbox|google drive/i.test(root)) {
    const cache = process.platform === 'win32'
      ? env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
      : env.XDG_CACHE_HOME ?? join(homedir(), '.cache');
    env.CARGO_TARGET_DIR = join(cache, 'reevz-editz-target');
    console.log(`Build output goes to ${env.CARGO_TARGET_DIR} (outside the synced folder).`);
  }
  return env;
}
