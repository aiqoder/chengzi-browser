<script setup lang="ts">
import { computed } from 'vue'
import { markdownBlocks } from '@/lib/markdown'
import { copy, revealFile } from '@/stores/browser'

const props = defineProps<{ text: string; running: boolean; workspace?: string }>()
const answer = computed<ReturnType<typeof markdownBlocks>>(previous =>
  markdownBlocks(props.text, props.running ? previous : undefined))

function answerClick(event: MouseEvent) {
  const button = (event.target as Element).closest('button')
  if (button?.dataset.reveal) {
    void revealFile(button.dataset.reveal, props.workspace)
    return
  }
  const code = button?.closest('.md-code')?.querySelector('pre code')
  if (code) void copy(code.textContent ?? '')
}
</script>

<template>
  <div class="markdown answer-body" :class="{ streaming: running }" @click="answerClick">
    <div class="answer-text">
      <div v-for="(block, index) in answer.blocks" :key="index" class="answer-block" v-html="block" />
    </div>
    <div v-if="answer.sources.length" class="references">
      来源
      <a v-for="source in answer.sources" :key="source.href" :href="source.href" :title="source.href">
        <span>{{ source.number }}</span><span class="clip">{{ source.domain }}</span>
      </a>
    </div>
  </div>
</template>

<style scoped>
.answer-body {
  --mono: ui-monospace, 'SFMono-Regular', Consolas, monospace;
  --body: color-mix(in srgb, var(--ec-fg) 42%, var(--ec-fg-muted));
  min-width: 0;
  color: var(--body);
  font-size: 12.5px;
  line-height: 1.72;
  user-select: text;
  overflow-wrap: anywhere;
}
.answer-text { display: grid; grid-template-columns: minmax(0, 1fr); gap: 9px }
.answer-block :deep(:is(p, ul, ol, blockquote, pre, h1, h2, h3, h4, h5, h6)) { margin: 0 }
.answer-block :deep(:is(h1, h2, h3, h4, h5, h6)) {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--ec-fg);
}
.answer-block :deep(strong) { font-weight: 600; color: var(--ec-fg) }
.answer-block :deep(ul) { list-style: disc }
.answer-block :deep(ol) { list-style: decimal }
.answer-block :deep(:is(ul, ol)) { padding-left: 17px }
.answer-block :deep(li) { margin: 0 }
.answer-block :deep(li::marker) { font: 11px var(--mono); color: var(--ec-fg-muted) }
.answer-block :deep(li + li),
.answer-block :deep(:is(li, blockquote) > * + *) { margin-top: 4px }
.answer-block :deep(hr) { margin: 0; border: 0; border-top: 1px solid var(--ec-border) }
.answer-block :deep(a) { color: var(--ec-accent); text-decoration: underline; text-underline-offset: 3px }
.answer-block :deep([data-reveal]) {
  display: inline;
  color: var(--ec-accent);
  font: inherit;
  text-align: inherit;
  overflow-wrap: anywhere;
  user-select: text;
  text-decoration: underline dotted;
  text-underline-offset: 3px;
}
.answer-block :deep([data-reveal]:hover) { text-decoration-style: solid }
.answer-block :deep(blockquote) {
  padding: 7px 10px;
  border-left: 2px solid var(--ec-accent);
  border-radius: 0 7px 7px 0;
  background: color-mix(in srgb, var(--ec-accent) 7%, transparent);
  font-size: 11px;
  color: var(--body);
}
.answer-block :deep(code) {
  padding: 1px 4px;
  border: 0;
  border-radius: 4px;
  background: color-mix(in srgb, var(--ec-fg) 10%, transparent);
  font: 10.5px/1.65 var(--mono);
}
.answer-block :deep(.md-table),
.answer-block :deep(.md-code) {
  border: 1px solid var(--ec-border);
  border-radius: 8px;
  overflow: hidden;
}
.answer-block :deep(.md-code-bar) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 6px 3px 10px;
  border-bottom: 1px solid var(--ec-border);
  background: var(--ec-canvas-inset);
  color: var(--ec-fg-muted);
  font: 9px/1.6 var(--mono);
}
.answer-block :deep(.md-code-bar > span) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.answer-block :deep([data-copy-code]) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 10px;
  user-select: none;
}
.answer-block :deep([data-copy-code]:hover) { background: var(--ec-canvas-inset); color: var(--ec-fg) }
.answer-block :deep([data-copy-code] svg) { width: 13px; height: 13px }
.answer-block :deep(pre) {
  padding: 9px 10px;
  border-radius: 0;
  background: var(--ec-canvas);
  color: var(--ec-fg);
  overflow-x: auto;
  font: 10.5px/1.65 var(--mono);
  white-space: pre;
  tab-size: 2;
}
.answer-block :deep(pre code) { padding: 0; background: none }
.answer-block :deep(.md-keyword) { color: var(--ec-accent) }
.answer-block :deep(.md-string) { color: var(--ec-success) }

.answer-block :deep(.md-table) { --fixed: var(--wide); overflow-x: auto }
.answer-block :deep(table) {
  display: table;
  table-layout: fixed;
  width: 100%;
  min-width: calc(var(--fixed) + var(--minimum));
  border-collapse: collapse;
  font-size: 11px;
  line-height: 1.55;
}
.answer-block :deep(:is(th, td)) {
  padding: 6px 8px;
  min-width: 0;
  border: 0;
  border-bottom: 1px solid var(--ec-border);
  vertical-align: top;
  text-align: left;
}
.answer-block :deep(th) {
  padding-block: 5px;
  background: color-mix(in srgb, var(--ec-fg) 4%, transparent);
  color: var(--ec-fg-muted);
  font-size: 9.5px;
  font-weight: 500;
}
.answer-block :deep(tr:last-child td) { border-bottom: 0 }
.answer-block :deep(.md-number) { font-family: var(--mono); font-variant-numeric: tabular-nums }
@container (width < 420px) {
  .answer-block :deep(.md-table) { --fixed: var(--narrow) }
  .answer-block :deep(.md-optional) { display: none }
}
@container (width < 360px) {
  .answer-block :deep(table) { min-width: max(304px, calc(var(--fixed) + var(--minimum))) }
}

.references {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 9px;
  color: var(--ec-fg-muted);
  font-size: 10px;
}
.references a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: min(100%, 145px);
  padding: 1px 6px;
  border: 1px solid var(--ec-border);
  border-radius: 99px;
  background: var(--ec-canvas-inset);
  color: var(--body);
  text-decoration: none;
}
.references a:hover { color: var(--ec-accent); border-color: currentColor }
.references a span:first-child { color: var(--ec-fg-muted); font: 9px var(--mono) }
.streaming .answer-block:last-child :deep(> :is(p, h1, h2, h3, h4, h5, h6)::after),
.streaming .answer-block:last-child :deep(> :is(ol, ul) > li:last-child::after),
.streaming .answer-block:last-child :deep(> blockquote > p:last-child::after),
.streaming .answer-block:last-child :deep(> .md-code pre code::after),
.streaming .answer-text:empty::after {
  content: '';
  display: inline-block;
  width: 6px;
  height: 12px;
  margin-left: 3px;
  vertical-align: -1px;
  background: var(--ec-accent);
  animation: blink 1s step-end infinite;
}
@keyframes blink { 50% { opacity: 0 } }
@media (prefers-reduced-motion: reduce) {
  .streaming :deep(*::after), .streaming .answer-text:empty::after { animation: none !important }
}
</style>
