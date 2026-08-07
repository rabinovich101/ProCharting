import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(packageRoot, 'symbols/us-stocks.txt');
const target = resolve(packageRoot, 'dist/services/market-data/symbols/us-stocks.txt');

mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
