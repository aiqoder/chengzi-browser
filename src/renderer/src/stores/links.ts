import { ref } from 'vue'
import { dialog, saved } from './browser'

export const defaults = [
  { title: 'GitHub', url: 'https://github.com/' },
  { title: '哔哩哔哩', url: 'https://www.bilibili.com/' },
  { title: '知乎', url: 'https://www.zhihu.com/' },
  { title: 'YouTube', url: 'https://www.youtube.com/' },
  { title: 'Notion', url: 'https://www.notion.so/' },
  { title: '豆瓣', url: 'https://www.douban.com/' },
  { title: '维基百科', url: 'https://www.wikipedia.org/' }
]
export const links = saved('links', structuredClone(defaults))
export const editIndex = ref(-1)
export function editLink(index: number) {
  editIndex.value = index
  dialog.value = 'links'
}
