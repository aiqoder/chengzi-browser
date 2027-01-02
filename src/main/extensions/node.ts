import { Worker } from 'node:worker_threads'

// A worker shares the Electron main process and its embedded Node runtime.
// Keep launcher preload flags out of plugins. This thread has full local privileges.
export function invokeNode(code: string, data: unknown, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<unknown>((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads')
      const plugin = { exports: {} }
      ;(function(module, exports, require) {
        ${code}
      })(plugin, plugin.exports, require)
      Promise.resolve(plugin.exports(workerData)).then(result => parentPort.postMessage(result))
    `, { eval: true, workerData: data, execArgv: [], name: 'plugin-node' })
    let settled = false
    function finish(error?: Error, result?: unknown) {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', cancel)
      clearTimeout(timer)
      void worker.terminate()
      if (error) reject(error)
      else resolve(result)
    }
    const cancel = () => finish(new Error('插件已关闭'))
    const timer = setTimeout(() => finish(new Error('Node.js 调用超时')), 30000)
    signal.addEventListener('abort', cancel, { once: true })
    worker.once('message', result => finish(undefined, result))
    worker.once('error', error => finish(error instanceof Error ? error : new Error(String(error))))
    worker.once('exit', () => finish(new Error('Node.js 未返回结果')))
  })
}
