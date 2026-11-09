import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router/index.js'
import './styles.css'
import 'virtual:uno.css'
/** Mount one Vue application with shared state and layout scroll routing.
 * @type {import('vue').App}
 */
const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
