import { createApp } from 'vue'
import { createPinia } from 'pinia'
import type { Bridge } from '../../shared/types'
import App from './App.vue'
import './assets/browser.css'

declare global {
  interface Window { chengzi: Bridge }
}

createApp(App).use(createPinia()).mount('#app')
