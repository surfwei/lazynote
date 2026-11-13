import DOMPurify from 'dompurify'

/** One lazily loaded engine shared by article and collected-body renderers.
 * @type {Promise<typeof import('mermaid').default>|undefined}
 */
let engine
/** Unique SVG identities keep markers isolated across diagrams and route changes.
 * @type {number}
 */
let sequence = 0

/** Load local diagram code only when a Mermaid fence is actually displayed.
 * @returns {Promise<typeof import('mermaid').default>} Engine initialized with application-owned security and theme.
 */
function diagramEngine() {
  if (!engine) {
    engine = import('mermaid').then(/** Prevent source directives from changing application-owned rendering policy.
     * @param {typeof import('mermaid')} module Locally bundled Mermaid module.
     * @returns {typeof import('mermaid').default} Initialized engine.
     */ (module) => {
        module.default.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          htmlLabels: false,
          layout: 'dagre',
          theme: 'base',
          fontFamily: 'WenKai, "PingFang SC", sans-serif',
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
        return module.default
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
   * @type {typeof import('mermaid').default} */
  const mermaid = await diagramEngine()
  /** Renderer-generated markup remains untrusted until sanitization.
   * @type {import('mermaid').RenderResult} */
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
