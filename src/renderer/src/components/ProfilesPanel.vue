<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ArrowUpRight, Check, Pencil, Plus, Shield, Trash2 } from 'lucide-vue-next'
import { defaultProfile, profileColors } from '../../../shared/browser-extra'
import type { BrowserState } from '../../../shared/types'
import { act, copyTab, dialog, profile, state, toast } from '@/stores/browser'

type Profile = BrowserState['profiles'][number]
const editing = ref<Profile>()
const confirmation = ref<{ item: Profile; deleting: boolean }>()
const busy = ref(false)
const field = ref<HTMLInputElement>()
const source = computed(() => state.value.tabs.find(t => t.id === copyTab.value))
const count = (id: string) => state.value.tabs.filter(t => t.profile === id).length

function edit(item?: Profile, ephemeral = false) {
  const color = profileColors[state.value.profiles.length % profileColors.length]
  editing.value = item ? { ...item } : { id: '', name: '', private: ephemeral, color }
  nextTick(() => field.value?.focus())
}
async function save() {
  const item = editing.value
  if (!item || busy.value) return
  busy.value = true
  const color = item.color || profileColors[0]
  const ok = await act(item.id ? { type: 'edit-profile', id: item.id, name: item.name, color } :
    { type: 'create-profile', private: !!item.private, name: item.name, color })
  busy.value = false
  if (ok) {
    editing.value = undefined
    if (!item.id) {
      dialog.value = ''
      if (state.value.profiles.length > 10) toast('空间较多，每个普通空间约占 10–50 MB')
    }
  }
}
async function open(id: string) {
  if (await act(copyTab.value ? { type: 'copy-to-profile', tab: copyTab.value, profile: id } :
    { type: 'open', profile: id })) dialog.value = ''
}
function confirm(item: Profile, deleting: boolean) {
  if (deleting && count(item.id)) return toast('请先关闭该空间的标签')
  confirmation.value = { item, deleting }
}
async function clean() {
  if (!confirmation.value || busy.value) return
  const { item, deleting } = confirmation.value
  busy.value = true
  const ok = await act({ type: deleting ? 'delete-profile' : 'clear-profile', id: item.id, confirmed: true })
  busy.value = false
  confirmation.value = undefined
  if (ok) toast(deleting ? '已删除空间' : '已清除网站数据')
}
</script>

<template>
  <form v-if="editing" class="stack" @submit.prevent="save">
    <label>{{ editing.id ? '编辑' : '新建' }}{{ editing.private ? '隐私' : '' }}空间
      <input ref="field" v-model.trim="editing.name" class="field" required maxlength="40" placeholder="空间名称" autocomplete="off">
    </label>
    <div class="row">
      <span>标签颜色</span><span class="spacer" />
      <button v-for="(color, i) in profileColors" :key="color" type="button" class="swatch" :style="{ background: color }"
        :aria-label="`颜色 ${i + 1}`" :aria-pressed="editing.color === color" @click="editing.color = color">
        <Check v-if="color === editing.color" />
      </button>
    </div>
    <small v-if="editing.private">隐私空间不记录历史。关窗时清除登录状态、书签、笔记和对话，已下载的文件仍会保留。</small>
    <small v-else>普通空间会在此设备上保留登录状态。更改名称或颜色不会退出登录。</small>
    <div class="row">
      <span class="spacer" />
      <button type="button" class="plain" :disabled="busy" @click="editing = undefined">取消</button>
      <button class="primary" :disabled="busy || !editing.name">{{ editing.id ? '保存' : '创建并打开' }}</button>
    </div>
  </form>
  <section v-else-if="confirmation" class="stack">
    <strong>{{ confirmation.deleting ? '删除空间' : '清除网站数据' }}「{{ confirmation.item.name }}」？</strong>
    <div v-if="confirmation.deleting">此空间的登录状态、历史、书签、笔记和对话将被删除，无法恢复。已下载的文件不受影响。</div>
    <div v-else>该空间所有网站需要重新登录。已打开的页面会重新加载，未保存的输入将丢失。其他空间不受影响。</div>
    <div class="row">
      <span class="spacer" />
      <button class="plain" :disabled="busy" @click="confirmation = undefined">取消</button>
      <button class="primary danger" :disabled="busy" @click="clean">{{ busy ? '正在清理…' : confirmation.deleting ? '确认删除' : '确认清除' }}</button>
    </div>
  </section>
  <template v-else>
    <p v-if="copyTab" class="muted">选择另一空间打开「{{ source?.title }}」，保留原标签。普通空间会记录该网址。</p>
    <p v-else class="muted">选择空间打开新标签。登录状态、历史、书签和对话按空间隔离，模型设置共用。</p>
    <div v-for="item in state.profiles" :key="item.id" class="row space">
      <button class="row identity" :disabled="source?.profile === item.id" @click="open(item.id)">
        <span class="avatar" :style="{ '--tone': item.color }">{{ Array.from(item.name)[0] }}</span>
        <span class="info">
          <span class="row">
            <span class="clip" :title="item.name">{{ item.name }}</span>
            <Shield v-if="item.private" /><Check v-if="profile === item.id" class="checked" />
          </span>
          <small>{{ item.private ? '隐私 · ' : '' }}{{ count(item.id) }} 个标签</small>
        </span>
        <ArrowUpRight v-if="copyTab && source?.profile !== item.id" />
      </button>
      <template v-if="!copyTab">
        <button class="ico" title="改名或换色" @click="edit(item)"><Pencil /></button>
        <button class="plain clear" @click="confirm(item, false)">清数据</button>
        <button class="ico remove" :disabled="item.id === defaultProfile"
          :title="item.id === defaultProfile ? '默认空间不可删除' : '删除空间'" @click="confirm(item, true)"><Trash2 /></button>
      </template>
    </div>
    <p v-if="state.profiles.length > 10" class="muted">空间较多，每个普通空间约占 10–50 MB 磁盘空间。</p>
    <div class="row actions">
      <button v-if="copyTab" class="plain" @click="copyTab = ''">管理空间</button>
      <template v-else>
        <button class="row plain" @click="edit(undefined, true)"><Shield />新建隐私空间</button>
        <button class="row primary" @click="edit()"><Plus />新建空间</button>
      </template>
    </div>
  </template>
</template>

<style scoped>
.space { padding:6px 0; gap:4px; border-bottom:1px solid var(--line) }
.identity { flex:1; padding:6px; gap:11px; text-align:left; border-radius:12px }
.identity:hover:not(:disabled) { background:var(--soft) }
.avatar { flex:none; border-radius:12px; width:36px; height:36px; display:grid; place-items:center; font-weight:600;
  background:color-mix(in srgb,var(--tone) 16%,var(--paper)); color:color-mix(in srgb,var(--tone) 72%,var(--ink)); border-left:4px solid var(--tone) }
.info { min-width:0; flex:1 }
.info svg { width:14px }
.checked { color:var(--accent) }
.clear { padding:8px }
.swatch { border-radius:50%; width:27px; height:27px; color:white; display:grid; place-items:center }
.actions { justify-content:flex-end; margin-top:20px }
.danger { background:var(--danger); color:var(--paper) }
.remove:hover:not(:disabled) { color:var(--danger) }
.stack,.muted { line-height:1.75; overflow-wrap:anywhere }
</style>
