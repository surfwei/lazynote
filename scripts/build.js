import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { compileScript, compileStyleAsync, compileTemplate, parse } from '@vue/compiler-sfc'

/** Resolve from this script, never from the note workspace invoking the CLI.
 * @type {string} */
const root = fileURLToPath(new URL('../', import.meta.url))
/** Published frontend output directory.
 * @type {string} */
const output = join(root, 'dist')
/** Isolated output retained only until a complete build succeeds.
 * @type {string} */
const staging = join(root, `.dist-${process.pid}`)
/** Compiled styles retain their SFC directory for relative CSS asset URLs.
 * @type {Map<string, {css:string, directory:string}>} */
const styles = new Map()

/** Surface every compiler error instead of shipping a partially compiled interface.
 * @param {Array<string | Error>} errors Compiler diagnostics.
 * @returns {void} Throws when compilation failed.
 */
function checkErrors(errors) {
  if (errors.length)
    throw new AggregateError(errors.map(/** Normalize textual Vue diagnostics.
     * @param {string | Error} error Compiler diagnostic.
     * @returns {Error} Throwable compiler error. */ error => typeof error === 'string' ? new Error(error) : error), 'Vue SFC compilation failed')
}

/** Compile real Vue SFC blocks with the same official compiler used by Vue tooling.
 * @type {import('bun').BunPlugin} */
const vue = {
  name: 'vue-sfc',
  /** Register SFC modules and their virtual CSS imports.
   * @param {import('bun').PluginBuilder} build Bun plugin registration API.
   * @returns {void} Registers the compiler callbacks. */
  setup(build) {
    build.onResolve({ filter: /\.vue\?style=\d+$/ }, /** Resolve only internal SFC CSS modules.
     * @param {import('bun').OnResolveArgs} args Generated import request.
     * @returns {import('bun').OnResolveResult} Virtual stylesheet identity. */ ({ path }) => ({ path, namespace: 'vue-style' }))
    build.onLoad({ filter: /.*/, namespace: 'vue-style' }, /** Expose compiled CSS to Bun's CSS bundler.
     * @param {import('bun').OnLoadArgs} args Virtual stylesheet request.
     * @returns {import('bun').OnLoadResult} CSS with its original asset resolution directory. */ ({ path }) => {
      /** Previously compiled scoped or global SFC style.
       * @type {{css:string, directory:string} | undefined} */
      const style = styles.get(path)
      if (!style)
        throw new Error(`Missing compiled Vue style: ${path}`)
      return { contents: style.css, loader: 'css', resolveDir: style.directory }
    })
    build.onLoad({ filter: /\.vue$/ }, /** Compile an SFC facade, template and every style block.
     * @param {import('bun').OnLoadArgs} args Resolved Vue source.
     * @returns {Promise<import('bun').OnLoadResult>} JavaScript facade consumed by Bun. */ async ({ path }) => {
      /** Original component source.
       * @type {string} */
      const source = await readFile(path, 'utf8')
      /** Official parser result, including syntax failures.
       * @type {ReturnType<typeof parse>} */
      const { descriptor, errors } = parse(source, { filename: path })
      checkErrors(errors)
      /** Current source uses JavaScript, HTML templates and plain optional scoped CSS.
       * @type {import('@vue/compiler-sfc').SFCBlock[]} */
      const blocks = [descriptor.script, descriptor.scriptSetup, descriptor.template, ...descriptor.styles].filter(Boolean)
      if (blocks.some(/** Reject unconfigured preprocessors rather than dropping content.
       * @param {import('@vue/compiler-sfc').SFCBlock} block Parsed SFC block.
       * @returns {boolean} Whether another loader would be required. */ block => block.src || (block.lang && !['js', 'css'].includes(block.lang))) || descriptor.styles.some(/** Detect unsupported CSS modules.
       * @param {import('@vue/compiler-sfc').SFCStyleBlock} style Parsed stylesheet.
       * @returns {boolean} Whether CSS module bindings are requested. */ style => style.module) || descriptor.customBlocks.length)
        throw new Error(`Unsupported external, preprocessed, module or custom SFC block: ${path}`)
      /** Stable scope identifier shared by the template, component and scoped styles.
       * @type {string} */
      const id = `data-v-${createHash('sha256').update(relative(root, path)).digest('hex').slice(0, 8)}`
      /** Whether this component needs a rendered scope attribute.
       * @type {boolean} */
      const scoped = descriptor.styles.some(/** Detect scoped CSS.
       * @param {import('@vue/compiler-sfc').SFCStyleBlock} style Parsed stylesheet.
       * @returns {boolean} Whether this style is scoped. */ style => style.scoped)
      /** Compiled setup macros, exposed template bindings and CSS variable injection.
       * @type {{content:string, bindings:import('@vue/compiler-sfc').BindingMetadata}} */
      const script = descriptor.script || descriptor.scriptSetup
        ? compileScript(descriptor, { id, isProd: true, genDefaultAs: '__sfc__' })
        : { content: 'const __sfc__ = {}', bindings: {} }
      /** Ordered facade fragments; imported CSS remains in component traversal order.
       * @type {string[]} */
      const parts = [script.content]
      if (descriptor.template) {
        /** Official template compilation with binding analysis and relative asset imports.
         * @type {ReturnType<typeof compileTemplate>} */
        const template = compileTemplate({
          source: descriptor.template.content,
          filename: path,
          id,
          scoped,
          isProd: true,
          compilerOptions: { bindingMetadata: script.bindings },
          transformAssetUrls: true,
        })
        checkErrors(template.errors)
        parts.push(template.code, '__sfc__.render = render')
      }
      if (scoped)
        parts.push(`__sfc__.__scopeId = ${JSON.stringify(id)}`)
      for (/** One source style block and its stable virtual-import index.
       * @type {[number, import('@vue/compiler-sfc').SFCStyleBlock]} */ const [index, style] of descriptor.styles.entries()) {
        /** Scoped selectors, deep selectors and CSS variable rewrites.
         * @type {Awaited<ReturnType<typeof compileStyleAsync>>} */
        const compiled = await compileStyleAsync({ source: style.content, filename: path, id, scoped: style.scoped, isProd: true })
        checkErrors(compiled.errors)
        /** Build-local stylesheet identity.
         * @type {string} */
        const key = `${path}?style=${index}`
        styles.set(key, { css: compiled.code, directory: dirname(path) })
        parts.push(`import ${JSON.stringify(key)}`)
      }
      parts.push('export default __sfc__')
      return {
        contents: parts.join('\n'),
        loader: 'js',
        resolveDir: dirname(path),
      }
    })
  },
}

/** Bundle isolated entry points so Web and published sites cannot import management code.
 * @param {string} directory Standalone frontend output root.
 * @param {string} source Entry module relative to the repository.
 * @returns {Promise<string[]>} Inventory of emitted asset paths for this entry only.
 */
async function buildFrontend(directory, source) {
  /** Production browser bundle and its complete emitted asset list.
   * @type {import('bun').BuildOutput} */
  const result = await Bun.build({
    entrypoints: [join(root, source)],
    outdir: directory,
    target: 'browser',
    format: 'esm',
    splitting: true,
    minify: true,
    publicPath: '/',
    naming: { entry: 'assets/[name]-[hash].[ext]', chunk: 'assets/[name]-[hash].[ext]', asset: 'assets/[name]-[hash].[ext]' },
    plugins: [vue],
    alias: { vue: resolve(root, 'node_modules/vue/dist/vue.runtime.esm-bundler.js') },
    conditions: ['browser', 'production'],
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      '__VUE_OPTIONS_API__': 'true',
      '__VUE_PROD_DEVTOOLS__': 'false',
      '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': 'false',
    },
    loader: { '.woff2': 'file', '.svg': 'file' },
    throw: false,
  })
  if (!result.success)
    throw new AggregateError(result.logs, 'Frontend build failed')
  /** Main JavaScript output used by the HTML entry.
   * @type {import('bun').BuildArtifact | undefined} */
  const entry = result.outputs.find(/** Select the executable entry, not extracted CSS.
   * @param {import('bun').BuildArtifact} file Emitted file.
   * @returns {boolean} Whether this is the application module. */ file => file.kind === 'entry-point' && file.path.endsWith('.js'))
  if (!entry)
    throw new Error('Frontend build produced no JavaScript entry')
  /** Convert a filesystem output path to its local HTTP URL.
   * @param {string} path Absolute emitted file path.
   * @returns {string} Root-relative URL.
   * @type {(path:string)=>string} */
  const assetUrl = path => `/${relative(directory, path).split('\\').join('/')}`
  /** HTML source with local entry references rewritten after bundling.
   * @type {string} */
  let html = await readFile(join(root, 'index.html'), 'utf8')
  /** Preserve the source HTML's inline SVG favicon behavior.
   * @type {string} */
  const favicon = await readFile(join(root, 'src/client/assets/favicon.svg'), 'utf8')
  html = html.replace('/src/client/assets/favicon.svg?inline', `data:image/svg+xml,${encodeURIComponent(favicon)}`)
  html = html.replace('/src/client/main.js', assetUrl(entry.path))
  /** Every extracted stylesheet, including imported syntax and SFC styles.
   * @type {import('bun').BuildArtifact[]} */
  const css = result.outputs.filter(/** Select extracted CSS outputs.
   * @param {import('bun').BuildArtifact} file Emitted file.
   * @returns {boolean} Whether the file is a stylesheet. */ file => file.path.endsWith('.css'))
  html = html.replace('</head>', `${css.map(/** Link every stylesheet without runtime style injection.
   * @param {import('bun').BuildArtifact} file Emitted stylesheet.
   * @returns {string} Local stylesheet link. */ file => `  <link rel="stylesheet" href="${assetUrl(file.path)}" />`).join('\n')}\n  </head>`)
  await Bun.write(join(directory, 'index.html'), html)
  return result.outputs.map(/** List installation-owned assets for static publication.
   * @param {import('bun').BuildArtifact} file Emitted file.
   * @returns {string} Asset path relative to the frontend build.
   */ file => assetUrl(file.path).slice(1))
}

try {
  await mkdir(staging, { recursive: true })
  await cp(join(root, 'public'), staging, { recursive: true })
  /** Never include the setting bundle in the reader's export manifest.
   * @type {string[]} */
  const assets = await buildFrontend(staging, 'src/client/main.js')
  await Bun.write(join(staging, 'publication-assets.json'), JSON.stringify(assets))
  await buildFrontend(join(staging, 'setting'), 'src/client/settings/main.js')
  await rm(output, { recursive: true, force: true })
  await rename(staging, output)
}
finally {
  await rm(staging, { recursive: true, force: true })
}
