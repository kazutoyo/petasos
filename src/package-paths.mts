import {resolve} from 'node:path';

export const packageRoot = resolve(import.meta.dirname, import.meta.filename.endsWith('.mts') ? '..' : '../..');
export const sourceDir = resolve(packageRoot, 'src');
