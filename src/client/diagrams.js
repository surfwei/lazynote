/**
 * @typedef {object} DiagramEngine
 * @property {(options: object) => void} initialize Configure the full local browser engine.
 * @property {(id: string, source: string) => Promise<{svg: string}>} render Render an inert diagram.
 */

import DOMPurify from 'dompurify'

/** One lazily loaded engine shared by article and collected-body renderers.
 * @type {Promise<DiagramEngine>|undefined}
 */
let engine
/** Unique SVG identities keep markers isolated across diagrams and route changes.
 * @type {number}
 */
let sequence = 0

/** Load the pinned full browser distribution instead of its npm build-tool dependency tree.
 * @returns {Promise<DiagramEngine>} The local engine; no note content leaves this machine.
 */
function loadEngine() {
  return new Promise(/** Resolve only after the same-origin browser bundle is available.
   * @param {(value: DiagramEngine) => void} resolve Publish the loaded engine.
   * @param {(error: Error) => void} reject Report a missing or invalid local distribution.
   * @returns {void} Installs the script and its lifecycle handlers.
   */ (resolve, reject) => {
    /** Trusted, version-pinned application asset, never an article-supplied URL.
     * @type {HTMLScriptElement} */
      const script = document.createElement('script')
      script.src = '/vendor/mermaid.min.js'
      script.onload = /** Read only the documented browser distribution's global export.
       * @returns {void} Publishes the engine or rejects a broken installation.
       */ () => {
        /** Full Mermaid API loaded by the classic browser bundle.
         * @type {DiagramEngine|undefined} */
        const mermaid = (/** @type {Window & {mermaid?: DiagramEngine}} */ (window)).mermaid
        if (mermaid)
          resolve(mermaid)
        else
          reject(new Error('本地图表引擎未正确加载'))
      }
      script.onerror = /** Keep broken installations visible instead of silently omitting diagrams.
       * @returns {void} Rejects an unavailable local asset.
       */ () => reject(new Error('无法加载本地图表引擎'))
      document.head.append(script)
    })
}

/** Load local diagram code only when a Mermaid fence is actually displayed.
 * @returns {Promise<DiagramEngine>} Engine initialized with application-owned security and theme.
 */
function diagramEngine() {
  if (!engine) {
    engine = loadEngine().then(/** Prevent source directives from changing application-owned rendering policy.
     * @param {DiagramEngine} module Locally bundled Mermaid module.
     * @returns {DiagramEngine} Initialized engine.
     */ (module) => {
        module.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          htmlLabels: false,
          layout: 'dagre',
          theme: 'base',
          fontFamily: '"IBM Plex Sans", "PingFang SC", sans-serif',
          maxTextSize: 50_000,
          maxEdges: 500,
          secure: [
            'secure',
            'securityLevel',
            'startOnLoad',
            'suppressErrorRendering',
            'htmlLabels',
            'layout',
            'theme',
            'themeCSS',
            'themeVariables',
            'fontFamily',
            'fontSize',
            'maxTextSize',
            'maxEdges',
            'dompurifyConfig',
            'flowchart',
          ],
          themeVariables: {
            primaryColor: '#edf1ec',
            primaryTextColor: '#202321',
            primaryBorderColor: '#8b998c',
            lineColor: '#788579',
            secondaryColor: '#f6f7f4',
            tertiaryColor: '#ffffff',
            background: '#ffffff',
            mainBkg: '#edf1ec',
            textColor: '#202321',
            fontSize: '16px',
          },
        })
        return module
      },
    )
  }
  return engine
}

/** Render one inert SVG; source callbacks and click bindings are never installed.
 * @param {string} source Exact Mermaid fence contents.
 * @returns {Promise<string>} Sanitized SVG markup without links, external images or embedded HTML.
 * @throws {Error} Propagates syntax, local asset-loading and layout failures to the visible source view.
 */
export async function renderDiagram(source) {
  /** Locally initialized engine; loading it does not send article text anywhere.
   * @type {DiagramEngine} */
  const mermaid = await diagramEngine()
  /** Renderer-generated markup remains untrusted until sanitization.
   * @type {{svg: string}} */
  const result = await mermaid.render(`lazynote-diagram-${++sequence}`, source)
  return DOMPurify.sanitize(result.svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: [
      'script',
      'foreignObject',
      'image',
      'a',
      'iframe',
    ],
    FORBID_ATTR: ['href', 'xlink:href'],
  })
}
