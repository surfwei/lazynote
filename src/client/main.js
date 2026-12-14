import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { readPublication } from './api/modules/publication.api.js'
import { publication } from './publication.js'
import { useWorkspace } from './stores/workspace.js'
import { loadPreferences } from './preferences.js'
import { router } from './router/index.js'
import './styles.css'
/** Mount one Vue application with shared state and layout scroll routing.
 * @type {import('vue').App}
 */
const app = createApp(App)
app.use(createPinia())
if (publication)
  useWorkspace().snapshot = await readPublication()
else
  await loadPreferences()
app.use(router)
await router.isReady()
app.mount('#app')
