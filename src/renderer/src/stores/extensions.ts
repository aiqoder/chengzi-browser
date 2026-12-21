import { computed, ref } from 'vue'
import { storeDetailId } from '../../../shared/webstore'
import type { ExtensionChange, ExtensionItem } from '../../../shared/extensions'
import { active, api, cleanError, manage, popup, toast } from './browser'

export const extensions = ref<ExtensionItem[]>([])
export const enabledExtensions = computed(() => extensions.value.filter(ext => ext.enabled))
export const extensionBusy = ref(false)
export const storePage = computed(() => {
  const id = storeDetailId(active.value?.url ?? '')
  if (id) return { id, installed: extensions.value.some(item => item.id === id) }
})

export async function changeExtension(change?: ExtensionChange) {
  if (extensionBusy.value) return
  extensionBusy.value = true
  if (change && !['pin', 'toggle'].includes(change.type)) popup.value = ''
  try {
    const before = extensions.value.length
    extensions.value = await api.extensions(change)
    if (change && extensions.value.length > before) toast('已添加扩展，刷新已打开的网页即可使用')
  } catch (error) { toast(cleanError(error)) }
  finally { extensionBusy.value = false }
}

export function runExtension(item: ExtensionItem) {
  if (!item.action && !item.options) return manage('extensions')
  void changeExtension({ type: item.action ? 'run' : 'options', id: item.id })
}
