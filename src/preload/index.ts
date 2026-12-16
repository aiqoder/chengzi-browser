import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '../shared/types'

function listen<T>(name: string, callback: (value: T) => void) {
  const handler = (_: Electron.IpcRendererEvent, value: T) => callback(value)
  ipcRenderer.on(name, handler)
  return () => ipcRenderer.off(name, handler)
}

const bridge: Bridge = {
  platform: process.platform,
  updateStatus: () => ipcRenderer.invoke('updateStatus'),
  checkUpdate: () => ipcRenderer.invoke('checkUpdate'),
  onUpdateStatus: fn => listen('updateStatus', fn),
  state: () => ipcRenderer.invoke('state'),
  act: action => ipcRenderer.invoke('act', action),
  bounds: rect => ipcRenderer.send('bounds', rect),
  preview: id => ipcRenderer.invoke('preview', id),
  taskPreview: id => ipcRenderer.invoke('taskPreview', id),
  settings: () => ipcRenderer.invoke('settings'),
  providers: () => ipcRenderer.invoke('providers'),
  activateProvider: (id, model) => ipcRenderer.invoke('activateProvider', id, model),
  removeProvider: id => ipcRenderer.invoke('removeProvider', id),
  probe: (config, key) => ipcRenderer.invoke('probe', config, key),
  capabilities: () => ipcRenderer.invoke('capabilities'),
  catalog: modelId => ipcRenderer.invoke('catalog', modelId),
  skills: () => ipcRenderer.invoke('skills'),
  levels: () => ipcRenderer.invoke('levels'),
  workspace: (profile, path) => ipcRenderer.invoke('workspace', profile, path),
  droppedDirectory: file => webUtils.getPathForFile(file),
  recent: () => ipcRenderer.invoke('recent'),
  schedules: profile => ipcRenderer.invoke('schedules', profile),
  changeSchedule: (profile, change) => ipcRenderer.invoke('changeSchedule', profile, change),
  onSchedulesChanged: fn => listen('schedulesChanged', fn),
  onScheduledChat: fn => listen('scheduledChat', fn),
  backgroundTasks: (profile, sessionId) => ipcRenderer.invoke('backgroundTasks', profile, sessionId),
  backgroundOutput: (profile, sessionId, id) => ipcRenderer.invoke('backgroundOutput', profile, sessionId, id),
  stopBackground: (profile, sessionId, id) => ipcRenderer.invoke('stopBackground', profile, sessionId, id),
  dismissBackground: (profile, sessionId, id) => ipcRenderer.invoke('dismissBackground', profile, sessionId, id),
  onBackgroundChanged: fn => listen('backgroundChanged', fn),
  sessions: () => ipcRenderer.invoke('sessions'),
  saveSession: chat => ipcRenderer.invoke('saveSession', chat),
  deleteSession: id => ipcRenderer.invoke('deleteSession', id),
  resetData: () => ipcRenderer.invoke('resetData'),
  ollamaModels: () => ipcRenderer.invoke('ollamaModels'),
  save: (config, key) => ipcRenderer.invoke('save', config, key),
  ask: request => ipcRenderer.invoke('ask', request),
  stop: id => ipcRenderer.send('stop', id),
  onState: fn => listen('state', fn),
  onVisit: fn => listen('visit', fn),
  onShortcut: fn => listen('shortcut', fn),
  onChat: fn => listen('chat', fn),
  onFind: fn => listen('found', fn)
}
contextBridge.exposeInMainWorld('chengzi', bridge)
