<script setup lang="ts">
import { ref } from 'vue'
defineProps<{ icon: string; size?: number }>()
const failed = ref(false)
</script>

<template>
  <span aria-hidden="true" :style="{ fontSize: (size ?? 18) + 'px' }">
    <img v-if="icon.startsWith('data:') && !failed" :src="icon" alt="" @error="failed = true">
    <template v-else>{{ failed ? '🧩' : icon }}</template>
  </span>
</template>

<style scoped>
span { display:grid; place-items:center; flex:none; width:1em; height:1em; line-height:1 }
img { width:100%; height:100%; object-fit:contain }
</style>
