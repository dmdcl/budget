// Dev-only, preloaded by npm test (node --import): lets Node tests import the
// browser modules in js/. In the browser, index.html's import map
// points 'firebase/...' to the CDN; here those names resolve to this folder's
// node_modules (the same SDK version, firebase 13.2.0). Needs Node >= 22.15.
import { registerHooks } from 'node:module';

const APP_DIR = new URL('../../js/', import.meta.url).href;
const FIREBASE_DIR = new URL('../package.json', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('firebase/') && context.parentURL?.startsWith(APP_DIR)) {
      return nextResolve(specifier, { ...context, parentURL: FIREBASE_DIR });
    }
    return nextResolve(specifier, context);
  },
});
