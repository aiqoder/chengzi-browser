import { safeStorage } from 'electron'

export function storage() {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('系统密钥存储不可用，请解锁系统密钥库后重试')
  }
  return safeStorage
}
