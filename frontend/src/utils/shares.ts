import { API_BASE } from '../constants/config'

// Only in this page's memory. Never export these capabilities with a report.
const managed = new Map<string, { revokeToken: string; expiresAt: number }>()

export function rememberShare({ id, revokeToken, expiresAt }: { id: string; revokeToken: string; expiresAt: number }) {
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id) ||
      typeof revokeToken !== 'string' || !/^[0-9a-f]{64}$/.test(revokeToken) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > 8.64e15) {
    throw new Error('The server may have stored the upload, but revocation is unavailable. No link was copied')
  }
  managed.set(id, { revokeToken, expiresAt })
}

export function activeShares() {
  const now = Date.now()
  for (const [id, value] of managed) if (value.expiresAt <= now) managed.delete(id)
  return Array.from(managed, ([id, { expiresAt }]) => ({ id, expiresAt }))
}

export async function revokeShare(id: string) {
  const link = managed.get(id)
  if (!link) return false
  const response = await fetch(`${API_BASE}/api/share/${id}`, {
    method: 'DELETE', redirect: 'error', headers: { Authorization: 'Bearer ' + link.revokeToken },
  })
  if (response.status !== 204) return false
  managed.delete(id)
  return true
}
