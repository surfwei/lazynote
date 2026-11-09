import { icons as carbon } from '@iconify-json/carbon'
import tailwindcss from '@tailwindcss/vite'
import presetIcons from '@unocss/preset-icons'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import { defineConfig } from 'vite-plus'
import XEUtils from 'xe-utils'
import { icons } from './src/client/icons.js'

/** Supply installed Carbon JSON through the loader interface, independent of the caller's content directory.
 * @returns {typeof carbon} Complete local Carbon collection consumed by UnoCSS.
 */
function carbonCollection() {
  return carbon
}

export default defineConfig({
  plugins: [
    vue(),
    tailwindcss(),
    UnoCSS({
      presets: [
        presetIcons({
          collections: { carbon: carbonCollection },
        }),
      ],
      safelist: XEUtils.values(icons),
      content: {
        pipeline: {
          include: [/\.(?:js|vue)(?:$|\?)/],
        },
      },
    }),
  ],
  server: { host: '127.0.0.1' },
  test: {
    include: ['tests/**/*.test.js'],
  },
})
