export const languages = {
  'zh-CN': '简体中文', 'zh-TW': '繁體中文', en: '英语', ja: '日语', ko: '韩语',
  fr: '法语', de: '德语', es: '西班牙语', it: '意大利语', pt: '葡萄牙语', ru: '俄语'
}
export const translationEngines = {
  free: 'Google 翻译（免费）', deepl: 'DeepL', model: '已配置的模型服务', google: 'Google Cloud Translation'
}
export const readingModes = { bilingual: '双语对照', translated: '仅看译文' }
export type Language = keyof typeof languages
export type TranslationEngine = keyof typeof translationEngines
export type ReadingMode = keyof typeof readingModes

export interface TranslationOptions {
  target: Language | 'system'
  engine: TranslationEngine
  serviceId?: string
  modelId?: string
  mode: ReadingMode
  automatic: boolean
  selection: boolean
}
export interface TranslationSettings extends TranslationOptions {
  system: Language
  configured: TranslationEngine[]
}
export interface PageTranslation {
  language: string
  mode: ReadingMode | 'original'
  busy: boolean
  error?: string
}
export interface TranslationCommand {
  token: string
  target: Language
  mode: PageTranslation['mode']
  selection: boolean
}
export type TranslationAction =
  | { type: 'translate'; documentId: string; mode: PageTranslation['mode'] }
  | { type: 'translation-settings'; options: TranslationOptions; key?: string; forget?: TranslationEngine }

export function translationEngineLabel(settings: TranslationSettings) {
  return settings.engine === 'model' && settings.modelId ? settings.modelId : translationEngines[settings.engine]
}

export function translationTarget(settings: TranslationSettings) {
  return settings.target === 'system' ? settings.system : settings.target
}

export function foreignLanguage(source: string, target: Language) {
  return !!source && source !== target.split('-')[0]
}
