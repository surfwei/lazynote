import manifest from '../package.json' with { type: 'json' }

/** Installed release version, embedded by Bun when producing the standalone executable.
 * @type {string}
 */
const version = manifest.version

/** Registry identity used to update this package, never the package manager itself.
 * @type {string}
 */
const packageName = manifest.name

export { packageName, version }
