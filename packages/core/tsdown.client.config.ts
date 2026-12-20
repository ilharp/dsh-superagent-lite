/**
 * The browser bundle of this package's client half: one single-entry plugin
 * built into `lib/client.js` for the Web client's module loader.
 */
import { fileURLToPath } from 'node:url'
import { clientBundle } from '../../scripts/clientBundle.ts'

const PACKAGE_DIR = fileURLToPath(new URL('.', import.meta.url))

export default clientBundle({
  dir: PACKAGE_DIR,
  packageName: 'dsh-superagent-lite',
  entry: 'src/client/index.tsx',
  externals: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-primitives/client',
  ],
})
