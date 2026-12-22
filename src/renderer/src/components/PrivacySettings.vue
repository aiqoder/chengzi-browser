<script setup lang="ts">
import { computed, ref } from 'vue'
import { Cookie, Database, Globe, History, KeyRound, ShieldCheck, Trash2 } from 'lucide-vue-next'
import { permissionLabels, type PrivacySettings } from '../../../shared/privacy'
import { act, history, state, toast } from '@/stores/browser'
import UiSwitch from './ui/UiSwitch.vue'

const props = defineProps<{ settings: PrivacySettings }>()
const sites = computed(() => Object.entries(props.settings.grants).sort(([a], [b]) => a.localeCompare(b)))
const busy = ref(false)
const items = {
  history: { icon: History, label: '浏览历史记录', detail: '包括历史记录和最近关闭的标签页，保留当前打开的标签页。' },
  storage: { icon: Cookie, label: 'Cookie 和网站数据', detail: '退出网站登录并重置网页标签页，未保存的内容可能丢失。保留已保存的密码。' },
  cache: { icon: Database, label: '缓存的图片和文件', detail: '再次打开网站时，加载速度可能会暂时变慢。' },
  passwords: { icon: KeyRound, label: '已保存的账号和密码', detail: '永久删除密码管理器中的所有网站账号和密码。' }
}

async function clear(data: keyof typeof items) {
  const { label, detail } = items[data]
  if (!window.confirm(`清除全部${label}？\n${detail}\n此操作无法撤销。`)) return
  busy.value = true
  try {
    if (data === 'history') {
      if (!await act({ type: 'clear-history' })) return
      history.value = []
    } else if (!await act({ type: 'clear-browsing-data', data, confirmed: true })) return
    toast('已清除' + label)
  } finally { busy.value = false }
}

async function reset(origin: string) {
  if (await act({ type: 'reset-permissions', origin })) toast('已重置权限，请刷新相关网页以结束正在使用的权限')
}
</script>

<template>
  <div class="privacy">
    <section>
      <h2 class="row"><ShieldCheck />网站权限</h2>
      <p>默认阻止网站获取位置、使用摄像头和麦克风、发送通知及读取剪贴板。点击地址栏左侧的按钮可单独授权。</p>
      <small v-if="!sites.length">尚未向任何网站授权</small>
      <div v-for="[origin, permissions] in sites" :key="origin" class="row entry">
        <Globe />
        <div class="identity">{{ origin }}<small>已允许{{ permissions.map(key => permissionLabels[key]).join('、') }}</small></div>
        <button class="plain" :aria-label="'重置权限 ' + origin" @click="reset(origin)">重置权限</button>
      </div>
    </section>
    <section>
      <div class="row">
        <div class="identity">保存浏览历史记录
          <small>关闭后不再添加访问记录和最近关闭的标签页。仍会恢复上次打开的标签页。</small>
        </div>
        <UiSwitch :value="settings.rememberHistory" aria-label="保存浏览历史记录"
          @update:value="act({ type: 'remember-history', enabled: $event })" />
      </div>
    </section>
    <section>
      <h2 class="row"><Trash2 />清除浏览数据</h2>
      <div v-for="(item, key) in items" :key="key" class="row entry">
        <component :is="item.icon" />
        <div class="identity">{{ item.label }}<small>{{ item.detail }}</small></div>
        <button class="plain" :class="{ danger: key === 'passwords' }" :aria-label="'清除' + item.label"
          :disabled="busy || (key === 'history' && !history.length && !state.closed?.length)" @click="clear(key)">清除…</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
section { padding:20px 24px }
section + section { border-top:1px solid var(--line) }
h2 { gap:10px }
h2 svg { color:var(--accent) }
p { font-size:13px; color:var(--secondary); margin:8px 0 12px; line-height:1.7 }
.entry { padding-top:14px; gap:14px }
.entry + .entry { margin-top:14px; border-top:1px solid var(--line) }
.entry > svg { color:var(--muted) }
.identity { flex:1; min-width:0; overflow-wrap:anywhere }
small { display:block; margin-top:3px }
.entry .danger { color:var(--danger) }
@container (max-width:500px) {
  section { padding:16px 12px }
  .entry { gap:6px }
  .entry > svg { display:none }
  .entry .plain { padding:8px }
}
</style>
