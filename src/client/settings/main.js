import { createApp, watch } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import { savedSettings } from '../api/modules/setting.api.js'
import { applyAppearance } from '../appearance.js'
import SettingsApp from './SettingsApp.vue'
import { tabs } from './tabs.js'
import '../carbon.css'
import './settings.css'

/** Settings have their own routes, root and security boundary.
 * @type {import('vue-router').Router} */
const router = createRouter({ history: createWebHashHistory(), routes: tabs })
document.title = '设置 · 懒记'
watch(savedSettings, applyAppearance)
createApp(SettingsApp).use(router).mount('#app')
