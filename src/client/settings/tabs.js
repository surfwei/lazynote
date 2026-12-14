import GeneralSettings from './GeneralSettings.vue'
import TaxonomySettings from './TaxonomySettings.vue'

/** Only actual installed management forms are reachable.
 * @type {import('vue-router').RouteRecordRaw[]} */
const tabs = [
  { path: '/', name: '常规', component: GeneralSettings },
  { path: '/taxonomy', name: '分类与词典', component: TaxonomySettings },
]

export { tabs }
