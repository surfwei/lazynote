import GeneralSettings from './GeneralSettings.vue'
import HealthSettings from './HealthSettings.vue'

/** Only actual installed management forms are reachable.
 * @type {import('vue-router').RouteRecordRaw[]} */
const tabs = [
  { path: '/', name: '常规', component: GeneralSettings },
  { path: '/health', name: '健康与历史', component: HealthSettings },
]

export { tabs }
