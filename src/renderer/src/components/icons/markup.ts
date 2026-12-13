/**
 * 给 v-html 用的原始 SVG 标记。
 *
 * markdown 渲染出来的是 HTML 字符串，塞不进 Vue 组件，所以这类图标只能以字符串形式存在。
 * 每个条目都对应 components/icons 下的同名组件：改图形时两边要一起改，
 * tests/icon-components.test.mjs 会比对两边的路径数据是否一致。
 */

/** 代码块右上角的复制按钮图标（对应 CopyIcon.vue）。 */
export const COPY_ICON_SVG =
  '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M5.9 5.9V3.9c0-.5.4-.9.9-.9h5.3c.5 0 .9.4.9.9v5.3c0 .5-.4.9-.9.9h-2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M3.9 5.3h5.1c.5 0 .9.4.9.9v5.3c0 .5-.4.9-.9.9H3.9c-.5 0-.9-.4-.9-.9V6.2c0-.5.4-.9.9-.9Z" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'
