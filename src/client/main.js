import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { loadPreferences } from './preferences.js'
import { router } from './router/index.js'
import './styles.css'
/** Mount one Vue application with shared state and layout scroll routing.
 * @type {import('vue').App}
 */
const app = createApp(App)
app.use(createPinia())
await loadPreferences()
app.use(router)
app.mount('#app')
