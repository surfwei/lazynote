import AppearanceSettings from './AppearanceSettings.vue'
import GeneralSettings from './GeneralSettings.vue'

/** Only actual installed management forms are reachable.
 * @type {import('vue-router').RouteRecordRaw[]} */
const tabs = [
  { path: '/', name: '常规', component: GeneralSettings },
  { path: '/appearance', name: '外观', component: AppearanceSettings },
]

export { tabs }
