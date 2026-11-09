import tailwindcss from '@tailwindcss/vite'
import presetIcons from '@unocss/preset-icons'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  plugins: [
    vue(),
    tailwindcss(),
    UnoCSS({
      presets: [
        presetIcons(),
      ],
      content: {
        filesystem: ['src/client/**/*.{js,vue}'],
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
