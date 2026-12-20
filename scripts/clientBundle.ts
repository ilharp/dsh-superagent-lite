/**
 * Shared build preset for this package's browser bundle: the lazy-CJS artifact
 * `window.__ModuleLoader__.load({ id, factory, meta })` the Web client loads
 * for a `dsh.client` package. Platform module-table words stay external; CSS
 * Modules compile into hashed class maps plus a deferred stylesheet producer;
 * any other `@deepseek-ai/*` value import fails the build.
 */
import { readFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { transform } from 'lightningcss'
import type { TsdownPlugin, UserConfig } from 'tsdown'
import { Rolldown, defineConfig } from 'tsdown'

/** Options of one package's browser bundle. */
export interface ClientBundleOptions {
  /** Package root; normally `import.meta.dirname` of the package's tsdown config. */
  readonly dir: string
  /** Package name the bundle registers; the module system's row id. */
  readonly packageName: string
  /** Entry file, package-relative. */
  readonly entry: string
  /** Output file inside `lib`, default `client.js`. */
  readonly outFile?: string
  /** Module-table specifiers the injected `require` answers; everything else is bundled. */
  readonly externals?: readonly string[]
}

/** Virtual-id wrapper keeping module CSS away from tsdown's own css pipeline. */
const CSS_VIRTUAL_PREFIX = '\0superagent-lite-css:'
const CSS_VIRTUAL_SUFFIX = '.mjs'

/** Stylesheet path within the package, the key of its metadata record. */
interface CompiledClientStyle {
  readonly path: string
  readonly expression: string
}

const STYLE_MARKER = '/*__SUPERAGENT_LITE_STYLE_META__*/'

/**
 * Build the tsdown config of this package's browser bundle.
 * @param options - the package, its entry and the modules the module table answers.
 * @returns the tsdown config.
 */
export function clientBundle(options: ClientBundleOptions): UserConfig {
  const packageDir = options.dir
  const packageName = options.packageName
  const entryFile = options.outFile ?? 'client.js'
  const externals = new Set(options.externals ?? [])
  const styles = new Map<string, CompiledClientStyle>()

  /** Package-relative stylesheet path of one physical file. */
  function stylePathOf(fileId: string): string {
    const path = relative(packageDir, fileId)
    if (path.startsWith('..')) {
      throw new Error(`${packageName} client bundle: stylesheet ${fileId} is outside the package`)
    }
    return path.split('\\').join('/')
  }

  function clientPlugins(): TsdownPlugin[] {
    return [
      {
        // One build's stylesheet records must not leak into the next (watch rebuilds).
        name: 'superagent-lite-style-reset',
        buildStart() {
          styles.clear()
        },
      },
      {
        // Build-time mirror of the module-edge rules: declared externals stay external, and every other
        // @deepseek-ai value import is a build error.
        name: 'superagent-lite-bundle-purity',
        resolveId(source: string) {
          if (!source.startsWith('@deepseek-ai/')) return null
          if (externals.has(source)) return null
          throw new Error(
            `${packageName} client bundle: "${source}" is not in the module-table externals — ` +
              'cross-plugin value imports are forbidden; consume mounted cordis services instead ' +
              '(type-only imports are erased and never reach this gate)',
          )
        },
      },
      {
        name: 'superagent-lite-css-modules-inline',
        resolveId(source: string, importer: string | undefined) {
          if (!source.endsWith('.module.css')) return null
          if (importer === undefined) return null
          return CSS_VIRTUAL_PREFIX + resolve(dirname(importer), source) + CSS_VIRTUAL_SUFFIX
        },
        async load(virtualId: string) {
          if (!virtualId.startsWith(CSS_VIRTUAL_PREFIX)) return null
          const fileId = virtualId.slice(CSS_VIRTUAL_PREFIX.length, -CSS_VIRTUAL_SUFFIX.length)
          const compiled = transform({
            filename: fileId,
            code: await readFile(fileId),
            cssModules: { pattern: '[hash]_[local]' },
            minify: true,
          })
          const classMap: Record<string, string> = {}
          for (const [local, exp] of Object.entries(compiled.exports ?? {})) classMap[local] = exp.name
          styles.set(virtualId, {
            path: stylePathOf(fileId),
            expression: JSON.stringify(compiled.code.toString()),
          })
          return {
            code: `export default ${JSON.stringify(classMap)};`,
            moduleSideEffects: 'no-treeshake',
          }
        },
      },
      {
        name: 'superagent-lite-style-factory',
        renderChunk(code: string) {
          const marker = code.indexOf(STYLE_MARKER)
          if (marker < 0 || code.includes(STYLE_MARKER, marker + STYLE_MARKER.length)) {
            throw new Error(`${packageName} client bundle: missing or repeated style factory marker`)
          }
          const resources = [...styles.values()]
          const expression = resources
            .map(style => `${JSON.stringify(style.path)}: { text: (context) => ${style.expression} }`)
            .join(',')
          const replacement = resources.length === 0
            ? ''
            : `, meta: () => ({ stylesheets: {${expression}} })`
          const output = new Rolldown.RolldownMagicString(code)
          output.overwrite(marker, marker + STYLE_MARKER.length, replacement)
          return output
        },
      },
    ]
  }

  return defineConfig({
    entry: { client: options.entry },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2024',
    dts: false,
    sourcemap: true,
    minify: { compress: false, mangle: false },
    clean: false,
    deps: {
      neverBundle: (specifier: string) => externals.has(specifier),
      alwaysBundle: (specifier: string) => !externals.has(specifier),
    },
    inputOptions: {
      resolve: {
        conditionNames: ['production', 'browser', 'import', 'module', 'default'],
      },
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }),
    },
    plugins: clientPlugins(),
    outputOptions: {
      entryFileNames: entryFile,
      chunkFileNames: '[name].js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(packageName)}, factory: (require) => {`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: `return module.exports; }${STYLE_MARKER} });`,
    },
  })
}
