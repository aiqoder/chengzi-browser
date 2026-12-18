import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '../shared/types'

function listen<T>(name: string, callback: (value: T) => void) {
  const handler = (_: Electron.IpcRendererEvent, value: T) => callback(value)
  ipcRenderer.on(name, handler)
  return () => ipcRenderer.off(name, handler)
}

const bridge: Bridge = {
  platform: process.platform,
  logins: change => ipcRenderer.invoke('logins', change),
  updateStatus: () => ipcRenderer.invoke('updateStatus'),
  checkUpdate: () => ipcRenderer.invoke('checkUpdate'),
  onUpdateStatus: fn => listen('updateStatus', fn),
  state: () => ipcRenderer.invoke('state'),
  act: action => ipcRenderer.invoke('act', action),
  bounds: rect => ipcRenderer.send('bounds', rect),
  preview: id => ipcRenderer.invoke('preview', id),
  pickBlock: id => ipcRenderer.invoke('pickBlock', id),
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
  workspace: (path) => ipcRenderer.invoke('workspace', path),
  droppedPath: file => webUtils.getPathForFile(file),
  useTrash: enabled => ipcRenderer.invoke('useTrash', enabled),
  recent: () => ipcRenderer.invoke('recent'),
  schedules: () => ipcRenderer.invoke('schedules'),
  changeSchedule: (change) => ipcRenderer.invoke('changeSchedule', change),
  onSchedulesChanged: fn => listen('schedulesChanged', fn),
  onScheduledChat: fn => listen('scheduledChat', fn),
  backgroundTasks: (sessionId) => ipcRenderer.invoke('backgroundTasks', sessionId),
  backgroundOutput: (sessionId, id) => ipcRenderer.invoke('backgroundOutput', sessionId, id),
  stopBackground: (sessionId, id) => ipcRenderer.invoke('stopBackground', sessionId, id),
  dismissBackground: (sessionId, id) => ipcRenderer.invoke('dismissBackground', sessionId, id),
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
