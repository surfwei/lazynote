import AppearanceSettings from './AppearanceSettings.vue'
import GeneralSettings from './GeneralSettings.vue'
import TaxonomySettings from './TaxonomySettings.vue'
import ModelsSettings from './ModelsSettings.vue'
import PublishSettings from './PublishSettings.vue'

/** Only actual installed management forms are reachable.
 * @type {import('vue-router').RouteRecordRaw[]} */
const tabs = [
  { path: '/', name: '常规', component: GeneralSettings },
  { path: '/appearance', name: '外观', component: AppearanceSettings },
]

export { tabs }
