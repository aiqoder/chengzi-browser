<script setup lang="ts">
import { ref } from 'vue'
import { folderPaths, noteFolders, type NoteFolder } from '@/stores/notes'
import UiDialog from '@/components/ui/UiDialog.vue'

const props = defineProps<{ folder?: NoteFolder }>()
const emit = defineEmits<{ close: []; saved: [id: string] }>()
const name = ref(props.folder?.name || '')
const parent = ref(props.folder?.parent || '')
const error = ref('')

function save() {
  const clean = name.value.trim()
  if (!clean) {
    error.value = '请输入文件夹名称'
    return
  }
  if (noteFolders.value.some(f => f.id !== props.folder?.id && f.parent === parent.value && f.name === clean)) {
    error.value = '此位置已有同名文件夹'
    return
  }
  const id = props.folder?.id || crypto.randomUUID()
  if (props.folder) props.folder.name = clean
  else noteFolders.value.push({ id, name: clean, parent: parent.value })
  emit('saved', id)
}
</script>

<template>
  <UiDialog show :title="folder ? '重命名文件夹' : '新建文件夹'" width="380px" @update:show="emit('close')">
    <form class="stack" @submit.prevent="save">
      <label>文件夹名称<input v-model="name" class="field" autofocus maxlength="64" @input="error = ''"></label>
      <label v-if="!folder && folderPaths.length">位置
        <select v-model="parent" class="field" @change="error = ''">
          <option value="">根目录</option>
          <option v-for="item in folderPaths" :key="item.id" :value="item.id">{{ item.path }}</option>
        </select>
      </label>
      <div v-if="error" class="failure" role="alert">{{ error }}</div>
      <div class="row">
        <span class="spacer" />
        <button type="button" class="plain" @click="emit('close')">取消</button>
        <button class="primary">{{ folder ? '保存' : '创建' }}</button>
      </div>
    </form>
  </UiDialog>
</template>
