import GeneralSettings from './GeneralSettings.vue'
import TaxonomySettings from './TaxonomySettings.vue'
import ModelsSettings from './ModelsSettings.vue'
import PublishSettings from './PublishSettings.vue'

/** Only actual installed management forms are reachable.
 * @type {import('vue-router').RouteRecordRaw[]} */
const tabs = [
  { path: '/', name: '常规', component: GeneralSettings },
  { path: '/taxonomy', name: '分类与词典', component: TaxonomySettings },
  { path: '/models', name: '模型和偏好', component: ModelsSettings },
  { path: '/publish', name: '发布与 SEO', component: PublishSettings },
]

export { tabs }
