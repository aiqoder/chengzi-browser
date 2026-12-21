import { ref } from 'vue'
import { internalPages } from '../../../shared/browser-extra'
import { playerHome } from '../../../shared/addresses'
import { dialog, saved } from './browser'

export const defaults = [
  { title: '橙子播放器', url: playerHome },
  { title: '阅读笔记', url: internalPages.notes }
]
// 旧版默认站点：用户没有改动过时整体替换成内置播放器和阅读笔记。
const legacyDefaults = [
  'https://github.com/', 'https://www.bilibili.com/', 'https://www.zhihu.com/',
  'https://www.youtube.com/', 'https://www.notion.so/', 'https://www.douban.com/',
  'https://www.wikipedia.org/'
]
export const links = saved('links', structuredClone(defaults))
if (Array.isArray(links.value) && links.value.length === legacyDefaults.length &&
  links.value.every((link, index) => link?.url === legacyDefaults[index])) {
  links.value = structuredClone(defaults)
}
export const editIndex = ref(-1)
export function editLink(index: number) {
  editIndex.value = index
  dialog.value = 'links'
}
export function removeLink(index: number) {
  if (index >= 0 && index < links.value.length) links.value.splice(index, 1)
}
