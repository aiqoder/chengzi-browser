<script setup lang="ts">
import { computed } from 'vue'
import { BookMarked, Check, Globe2, History, RotateCcw, Star } from 'lucide-vue-next'
import {
  act, active, bookmark, currentProfile, keys, manage, marked, mod, myBookmarks, myHistory,
  navigate, popup, showBookmarkBar, state
} from '@/stores/browser'

const props = defineProps<{ kind: 'bookmarks' | 'history' }>()
const sites = computed(() => (props.kind === 'history' ? myHistory : myBookmarks).value.slice(0, 8))
function restore(id: string) {
  popup.value = ''
  void act({ type: 'restore-tab', id })
}
</script>

<template>
  <template v-if="kind === 'bookmarks'">
    <button class="row option" :disabled="!active?.url" @click="bookmark">
      <Star />{{ marked ? '编辑此网页的书签' : '为此网页添加书签' }}<small>{{ mod }}D</small>
    </button>
    <button class="row option" @click="manage('bookmarks')"><BookMarked />书签管理器<small>{{ keys.bookmarks }}</small></button>
    <button class="row option" @click="showBookmarkBar = !showBookmarkBar; popup = ''">
      <Check :style="{ opacity: Number(showBookmarkBar) }" />显示书签栏<small>{{ keys.bookmarkBar }}</small>
    </button>
  </template>
  <template v-else>
    <button class="row option" @click="manage('history')"><History />查看全部历史记录<small>{{ keys.history }}</small></button>
    <template v-if="state.closed?.length">
      <hr><div class="caption">最近关闭的标签页</div>
      <button v-for="tab in state.closed" :key="tab.id" class="row option" :title="tab.url" @click="restore(tab.id)">
        <RotateCcw /><span class="clip">{{ tab.title }}</span>
      </button>
    </template>
  </template>
  <hr>
  <div class="caption">{{ kind === 'history' ? '最近访问' : '最近添加' }}</div>
  <button v-for="site in sites" :key="site.url + site.time" class="row option" :title="site.url"
    @click="navigate(site.url, $event.ctrlKey || $event.metaKey, false)" @click.middle="navigate(site.url, true, false)">
    <Globe2 /><span class="clip">{{ site.title }}</span>
  </button>
  <div v-if="!sites.length" class="caption">
    {{ kind === 'bookmarks' ? '还没有书签' : currentProfile?.private ? '隐私空间不记录浏览历史' : '还没有浏览记录' }}
  </div>
</template>
