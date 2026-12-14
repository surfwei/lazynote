import AppearanceSettings from './AppearanceSettings.vue'
import GeneralSettings from './GeneralSettings.vue'
import HealthSettings from './HealthSettings.vue'
import TaxonomySettings from './TaxonomySettings.vue'
import ModelsSettings from './ModelsSettings.vue'
import PublishSettings from './PublishSettings.vue'

/** Only actual installed management forms are reachable.
 * @type {import('vue-router').RouteRecordRaw[]} */
const tabs = [
  { path: '/', name: '常规', component: GeneralSettings },
  { path: '/appearance', name: '外观', component: AppearanceSettings },
  { path: '/taxonomy', name: '分类与词典', component: TaxonomySettings },
  { path: '/models', name: '模型和偏好', component: ModelsSettings },
  { path: '/health', name: '健康与历史', component: HealthSettings },
  { path: '/publish', name: '发布与 SEO', component: PublishSettings },
]

export { tabs }
