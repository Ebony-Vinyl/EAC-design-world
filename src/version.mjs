import { readFileSync } from 'node:fs';

// Snapshot at module load: installing an update must not relabel the running code.
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
