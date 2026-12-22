<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { Bot, ChevronRight, ExternalLink, Github, Heart, Info, KeyRound, Languages, Palette, Search, ShieldCheck, Star, Trash2, PanelsTopLeft, Workflow } from 'lucide-vue-next'
import { version } from '../../../../package.json'
import {
  api, engine, engines, keys, model, navigate, toast, settingsSection as section,
  showBookmarkBar, showHome, state, type SettingsSection
} from '@/stores/browser'
import { appearanceList } from '@/theme/github'
import { useThemeStore } from '@/stores/themeStore'
import orange from '@/assets/orange.svg'
import wechatQr from '@/assets/wechat-qr.jpg'
import UiSwitch from './ui/UiSwitch.vue'
import TranslationSettings from './TranslationSettings.vue'
import Settings from './Settings.vue'
import PrivacySettings from './PrivacySettings.vue'
import PasswordManager from './PasswordManager.vue'

const props = defineProps<{ query: string }>()
const emit = defineEmits<{ clear: [] }>()
const theme = useThemeStore()
const update = ref<Awaited<ReturnType<typeof api.updateStatus>>>()
onUnmounted(api.onUpdateStatus(value => { update.value = value }))
void api.updateStatus().then(value => { update.value = value })
const trashName = api.platform === 'darwin' ? '废纸篓' : '回收站'
const useTrash = ref<boolean>()
const saving = ref(false)
async function trashSetting(enabled?: boolean) {
  if (enabled === false && !window.confirm('关闭后，AI 删除的文件和依赖库目录将永久删除。继续吗？')) return
  saving.value = true
  try { useTrash.value = await api.useTrash(enabled) }
  catch { toast('无法读取或保存删除设置') }
  finally { saving.value = false }
}
void trashSetting()
const scroll = ref<HTMLElement>()
const sections = {
  tabs: { icon: PanelsTopLeft, label: '标签页与文件', detail: '手动分组、AI 自动分组、删除文件、废纸篓和回收站' },
  privacy: { icon: ShieldCheck, label: '隐私与安全', detail: '网站权限、位置信息、摄像头、麦克风、通知、剪贴板、历史记录、清除浏览数据、Cookie、网站数据、缓存和密码' },
  passwords: { icon: KeyRound, label: '密码管理', detail: '登录账号、记住密码、保存密码和自动填充' },
  appearance: { icon: Palette, label: '外观', detail: '主题、深色模式、主页按钮和书签栏' },
  search: { icon: Search, label: '搜索引擎', detail: `地址栏与助手共用 · ${Object.keys(engines).join('、')}` },
  translation: { icon: Languages, label: '网页翻译', detail: '自动翻译、双语对照、划词翻译、目标语言、Google、DeepL、已配置的模型服务和 API Key' },
  model: { icon: Bot, label: '模型服务', detail: '国内供应商快捷配置、DeepSeek、Kimi、MiniMax、千问、智谱、小米、Ollama、自定义接口和 API Key' },
  about: { icon: Info, label: '关于橙子浏览器', detail: `版本 ${version}、检查更新、公众号、捐赠支持、清除全部浏览数据与设置` },
  design: { icon: Workflow, label: '浏览器架构与数据流', detail: '网页隔离、浏览器 Agent 与工具权限' }
}
const ids = Object.keys(sections) as SettingsSection[]
const matches = computed(() => ids.filter(id =>
  `${sections[id].label} ${sections[id].detail}`.toLowerCase().includes(props.query.trim().toLowerCase())))
function select(id: SettingsSection) {
  emit('clear')
  section.value = id
}
watch([section, () => props.query], () => scroll.value?.scrollTo(0, 0))
</script>

<template>
  <div class="manager-body">
    <nav class="rail">
      <template v-for="id in ids" :key="id">
        <hr v-if="id === 'about'">
        <button v-if="id !== 'design'" class="row" :class="{ selected: !query && (id === section || id === 'about' && section === 'design') }"
          @click="select(id)"><component :is="sections[id].icon" />{{ sections[id].label }}</button>
      </template>
    </nav>
    <div ref="scroll" class="scroll-area" role="region" :aria-label="query.trim() ? '搜索结果' : sections[section].label">
      <div class="column">
        <template v-if="query.trim()">
          <h2 class="row bar">搜索结果</h2>
          <div v-if="!matches.length" class="empty"><Search />未找到相关设置<button class="plain" @click="emit('clear')">清空搜索</button></div>
          <div v-else class="card">
            <button v-for="id in matches" :key="id" class="row setting" @click="select(id)">
              <component :is="sections[id].icon" />
              <span>{{ sections[id].label }}<small>{{ sections[id].detail }}</small></span>
              <span class="spacer" /><ChevronRight />
            </button>
          </div>
        </template>
        <div v-show="!query.trim()" class="card">
          <template v-if="section === 'appearance'">
            <div class="row setting">
              主题<span class="spacer" />
              <div class="row choices">
                <button v-for="item in appearanceList" :key="item.id" :aria-pressed="theme.current === item.id"
                  @click="theme.setTheme(item.id)">{{ item.label }}</button>
              </div>
            </div>
            <div class="row setting">显示主页按钮<span class="spacer" /><UiSwitch v-model:value="showHome" aria-label="显示主页按钮" /></div>
            <div class="row setting">显示书签栏<span class="spacer" /><small>{{ keys.bookmarkBar }}</small>
              <UiSwitch v-model:value="showBookmarkBar" aria-label="显示书签栏" /></div>
          </template>
          <label v-else-if="section === 'search'" class="row setting">
            地址栏和助手共用的搜索引擎<span class="spacer" />
            <select v-model="engine" class="field"><option v-for="(_, key) in engines" :key="key">{{ key }}</option></select>
          </label>
          <TranslationSettings v-else-if="section === 'translation' && state.translation" :settings="state.translation" />
          <PrivacySettings v-else-if="section === 'privacy' && state.privacy" :settings="state.privacy" />
          <PasswordManager v-else-if="section === 'passwords'" />
          <div v-else-if="section === 'about'">
            <div class="row setting"><img :src="orange" width="44" alt="">
              <span>橙子浏览器 · {{ version }}<small role="status">{{ update?.message }}</small></span>
              <span class="spacer" />
              <button class="plain" :disabled="!update || update.busy" @click="api.checkUpdate()">检查更新</button>
            </div>
            <button class="row setting" title="https://github.com/aiqoder/chengzi-browser"
              @click="navigate('https://github.com/aiqoder/chengzi-browser', true)">
              <Github />
              <span>GitHub 仓库<small>aiqoder/chengzi-browser · 欢迎 Star 支持</small></span>
              <span class="spacer" />
              <Star />
            </button>
            <div class="row setting">
              <img class="qr" :src="wechatQr" width="104" height="104" alt="橙子浏览器微信公众号二维码">
              <span>微信公众号<small>微信扫码关注公众号，获取版本更新与使用动态</small></span>
            </div>
            <button class="row setting" title="https://juanzeng.yigechengzi.com/"
              @click="navigate('https://juanzeng.yigechengzi.com/', true)">
              <Heart />
              <span>捐赠支持<small>juanzeng.yigechengzi.com · 感谢你的支持</small></span>
              <span class="spacer" />
              <ExternalLink />
            </button>
            <div class="content">
              <p v-if="api.platform === 'darwin'">当前版本未使用 Apple 开发者证书签名。下载更新后，请退出浏览器，打开 DMG，将橙子浏览器拖入「应用程序」并选择「替换」。</p>
              <p>启用联网检索会向搜索服务发送查询。模型服务会收到对话、技能和工具结果，包括按需查询的当前网页内容。</p>
            </div>
            <button class="row setting" @click="select('design')">浏览器架构与数据流<span class="spacer" /><ChevronRight /></button>
            <button class="row setting reset" @click="api.resetData()">清除全部浏览数据与设置…<span class="spacer" /><Trash2 /></button>
          </div>
          <div v-else-if="section === 'design'" class="content">
            <strong>网页与标签页组</strong>
            <p>当前有 {{ state.tabs.length }} 个标签，{{ state.groups.length }} 个组。普通网页共享登录状态，定时任务使用独立的临时登录状态。</p>
            <strong>浏览器 Agent · {{ model?.model ?? '未选择模型' }}</strong>
            <p>网页不会随提问自动发送。模型可按需查询正文、页面控件、媒体和加载统计。打开网址、点击、填写、选择和下载前会请你确认。截图仅保存到你选择的位置。</p>
            <strong>工具与权限</strong>
            <p>模型通过工具操作浏览器、文件和命令。相对路径从工作目录解析，文件工具也能通过绝对路径访问其他目录，系统关键目录和敏感文件受保护。命令以当前用户权限运行。删除文件用 rm，整个文件夹只有依赖库目录能删。</p>
            <button class="plain" @click="select('model')">模型设置</button>
          </div>
          <div v-else class="content">
            <template v-if="section === 'tabs'">
              <div class="row setting">
                <span>删除文件时移到{{ trashName }}<small>适用于 AI 删除的文件和依赖库目录。关闭后将永久删除。</small></span>
                <span class="spacer" />
                <UiSwitch :value="useTrash !== false" :disabled="saving || useTrash === undefined"
                  :aria-label="'删除文件时移到' + trashName" @update:value="trashSetting" />
              </div>
              <strong>按会话自动分组</strong>
              <p>AI 优先复用同站点的已有标签，保留原分组。新开的页面按会话分组，任务结束后自动关闭整组。需要你登录、确认或继续操作时，整组会保留。</p>
              <strong>整理标签页</strong>
              <p>右键标签可新建组、加入手动组或移出组。点击组名可以折叠或展开。移出 AI 组的页面由你手动关闭。</p>
            </template>
            <Settings v-else />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.setting { width:100%; min-height:68px; padding:15px 24px; gap:16px; text-align:left }
.setting + .setting,.content + .setting { border-top:1px solid var(--line) }
button.setting:hover { background:var(--soft) }
.reset { color:var(--danger) }
.setting small { display:block; margin-top:2px }
.qr { width:104px; height:104px; padding:5px; border:1px solid var(--line); border-radius:12px; background:#fff; object-fit:contain }
.setting select { max-width:48%; width:195px; margin:0 }
.choices { gap:2px; padding:4px; background:var(--soft); border-radius:24px }
.choices button { padding:7px 14px; border-radius:22px; font-size:13px }
.choices button:hover { background:var(--hover) }
.choices [aria-pressed=true] { background:var(--paper); color:var(--accent); box-shadow:0 1px 4px #0002 }
.content { padding:22px 24px; line-height:1.75; overflow-wrap:anywhere }
.content p { margin:6px 0 18px; color:var(--secondary) }
@container (max-width:500px) {
  .setting { padding:12px; gap:6px; flex-wrap:wrap }
  .choices button { padding:7px 9px }
  .content { padding:14px }
}
</style>
