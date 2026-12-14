import GeneralSettings from './GeneralSettings.vue'
import PublishSettings from './PublishSettings.vue'

/** Only actual installed management forms are reachable.
 * @type {import('vue-router').RouteRecordRaw[]} */
const tabs = [
  { path: '/', name: '常规', component: GeneralSettings },
  { path: '/publish', name: '发布与 SEO', component: PublishSettings },
]

export { tabs }
