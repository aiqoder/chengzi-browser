import { contextBridge, ipcRenderer } from 'electron'

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('chengzi', {
    settings: () => ipcRenderer.invoke('plugin:settings'),
    page: (expression: string) => ipcRenderer.invoke('plugin:page', expression),
    node: (data: unknown) => ipcRenderer.invoke('plugin:node', data)
  })
}
