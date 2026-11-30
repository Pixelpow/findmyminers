/**
 * Chargeur des tests (`npm test`) : Node execute le TypeScript tel quel, mais
 * ne connait ni l'alias `@/` du projet ni les imports sans extension. Ce
 * crochet resout les deux, rien de plus.
 */
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const src = path.resolve(import.meta.dirname, '../src');

registerHooks({
  resolve(specifier, context, nextResolve) {
    let target = null;
    if (specifier.startsWith('@/')) {
      target = path.join(src, specifier.slice(2));
    } else if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      target = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    }
    if (target && !path.extname(target)) {
      for (const ext of ['.ts', '.tsx']) {
        if (existsSync(target + ext)) return nextResolve(pathToFileURL(target + ext).href, context);
      }
    }
    if (target && specifier.startsWith('@/')) return nextResolve(pathToFileURL(target).href, context);
    return nextResolve(specifier, context);
  },
});
