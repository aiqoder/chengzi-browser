<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Bell, Camera, ChevronRight, Clipboard, Cookie, LockKeyhole, MapPin, Mic, RotateCw,
  ShieldCheck, TriangleAlert, Volume2, VolumeX, X
} from 'lucide-vue-next'
import { canGrant, permissionLabels, type SitePermission } from '../../../shared/privacy'
import { act, active, manage, state, toast } from '@/stores/browser'
import UiSwitch from './ui/UiSwitch.vue'

const emit = defineEmits<{ dismiss: [] }>()
const origin = state.value.siteOrigin!
const documentId = active.value!.documentId!
const url = new URL(origin)
const secure = url.protocol === 'https:'
const icons = { geolocation: MapPin, camera: Camera, microphone: Mic, notifications: Bell, 'clipboard-read': Clipboard }
const grants = computed(() => state.value.privacy?.grants[origin] ?? [])
const changed = ref(false)
const clearing = ref(false)
async function change(permission: SitePermission, enabled: boolean) {
  if (await act({ type: 'site-permission', origin, documentId, permission, enabled })) changed.value = true
}
async function reset() {
  if (await act({ type: 'reset-permissions', origin })) changed.value = true
}
async function clearSite() {
  if (!window.confirm('清除 ' + origin + ' 的 Cookie 和网站数据？\n同一主域下的其他网站也可能退出登录。此网站的标签页将重新加载，未保存的内容可能丢失。')) return
  clearing.value = true
  if (await act({ type: 'clear-origin', origin, documentId, confirmed: true })) toast('已清除此网站的数据')
  clearing.value = false
}
</script>

<template>
  <section v-if="active" aria-label="网站信息和权限">
    <header class="row">
      <div class="identity">
        <strong>{{ url.host }}</strong>
        <small class="row" :class="{ warning: !secure }">
          <LockKeyhole v-if="secure" /><TriangleAlert v-else />
          {{ secure ? 'HTTPS 加密连接' : 'HTTP 连接未加密' }}
        </small>
      </div>
      <button class="ico" aria-label="关闭" @click="emit('dismiss')"><X /></button>
    </header>
    <hr>
    <div class="row caption">
      网站权限<span class="spacer" />
      <button v-if="grants.length" class="reset" @click="reset">重置权限</button>
    </div>
    <template v-if="canGrant(origin)">
      <div v-for="(label, key) in permissionLabels" :key="key" class="row control">
        <component :is="icons[key]" />{{ label }}<span class="spacer" />
        <small>{{ grants.includes(key) ? '允许' : '阻止' }}</small>
        <UiSwitch size="small" :aria-label="label" :value="grants.includes(key)" @update:value="change(key, $event)" />
      </div>
    </template>
    <div v-else class="caption">为保护隐私，此 HTTP 网站的敏感权限已被阻止。</div>
    <div class="row control">
      <VolumeX v-if="active.muted" /><Volume2 v-else />声音<span class="spacer" />
      <small>{{ active.muted ? '静音' : '允许' }}</small>
      <UiSwitch size="small" aria-label="声音" :value="!active.muted"
        @update:value="act({ type: 'mute', id: active.id, muted: !$event })" />
    </div>
    <button v-if="changed" class="row option refresh" @click="emit('dismiss'); act({ type: 'reload' })">
      <RotateCw />重新加载以应用权限更改
    </button>
    <hr>
    <button class="row option" :disabled="clearing" @click="clearSite"><Cookie />清除 Cookie 和网站数据…</button>
    <button class="row option" @click="manage('settings', 'privacy')">
      <ShieldCheck />隐私与安全<span class="spacer" /><ChevronRight />
    </button>
  </section>
</template>

<style scoped>
header { padding:10px 5px 8px 13px; align-items:flex-start }
.identity { flex:1; min-width:0; user-select:text }
strong { font-size:16px; font-weight:600; overflow-wrap:anywhere }
.identity small { margin-top:5px; gap:5px }
.identity svg { width:13px; height:13px }
.warning { color:var(--danger) }
.control { height:37px; gap:12px; padding:0 13px }
.control > svg { color:var(--secondary); width:16px; height:16px }
.reset,.refresh { color:var(--accent) }
.reset:hover { text-decoration:underline }
.refresh { background:var(--tint); margin-top:5px }
</style>
