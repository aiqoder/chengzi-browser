import type { Component } from 'vue'
export interface SelectOption {
  label: string
  value: string | number
  title?: string
  disabled?: boolean
  divided?: boolean
  /** 搜索时始终显示（例如「新建项目…」这类动作项），不参与关键字过滤。 */
  pinned?: boolean
  /** 设了就在选项前显示头像；空字符串用名称首字。 */
  avatar?: string
  /**
   * 厂商 / 模型名称，用于按关键字认官方标记（如包含 deepseek 就显示 DeepSeek 图标）。
   * 认识厂商时优先显示官方小图标，否则退回文案。
   */
  brand?: string
}

export interface MenuOption {
  label?: string
  key: string | number
  type?: 'divider'
  danger?: boolean
  /** 左侧小图标；下拉面板按「图标 + 文案」排版，与 macOS 原生菜单一致。 */
  icon?: Component
  /** 右侧的次级说明（不显示快捷键，只放少量提示文字）。 */
  hint?: string
}
