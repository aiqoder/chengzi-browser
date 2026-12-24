/** 底层操作可能不支持取消。停止等待后忽略迟到的结果，并清理定时器和监听。 */
export async function withTimeout<T>(
  start: () => Promise<T>, ms: number, message: string, signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted()
  let timer: NodeJS.Timeout | undefined
  let cancel: () => void
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal?.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  try {
    return await Promise.race([start(), interrupted])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel!)
  }
}
