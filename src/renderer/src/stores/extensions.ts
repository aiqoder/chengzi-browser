import { computed, ref } from 'vue'
import { matchesPlugin } from '../../../shared/extensions'
import type { ExtensionChange, ExtensionItem } from '../../../shared/extensions'
import { active, api, cleanError, popup, toast } from './browser'

export const extensions = ref<ExtensionItem[]>([])
export const enabledExtensions = computed(() => extensions.value.filter(ext => ext.enabled && matchesPlugin(ext, active.value?.url ?? '')))
export const extensionBusy = ref(false)
export async function changeExtension(change?: ExtensionChange) {
  if (extensionBusy.value) return
  extensionBusy.value = true
  if (change && !['pin', 'toggle', 'configure'].includes(change.type)) popup.value = ''
  try {
    const before = extensions.value
    extensions.value = await api.extensions(change)
    if (change?.type === 'import' && extensions.value.length > before.length) toast('插件已导入，请核对权限后启用')
    if (change?.type === 'toggle' &&
        before.find(item => item.id === change.id)?.enabled !== extensions.value.find(item => item.id === change.id)?.enabled) {
      toast('刷新已打开的网页以应用更改')
    }
    return true
  } catch (error) { toast(cleanError(error)) }
  finally { extensionBusy.value = false }
}

export function runExtension(item: ExtensionItem) {
  void changeExtension({ type: 'run', id: item.id })
}
