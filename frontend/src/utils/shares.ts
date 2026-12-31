import { API_BASE } from '../constants/config'

// Only in this page's memory. Never export these capabilities with a report.
const managed = new Map<string, { revokeToken: string; expiresAt: number }>()

export function rememberShare({ id, revokeToken, expiresAt }: { id: string; revokeToken: string; expiresAt: number }, response: Response) {
  const serverTime = Date.parse(response.headers.get('date') ?? '')
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id) ||
      typeof revokeToken !== 'string' || !/^[0-9a-f]{64}$/.test(revokeToken) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= 0 || expiresAt <= serverTime || expiresAt > 8.64e15) {
    throw new Error('The server may have stored the upload, but revocation is unavailable. No link was copied')
  }
  managed.set(id, { revokeToken, expiresAt })
}

export function activeShares() {
  // Browser time can be ahead of the server. Only discard a token after confirmed revocation.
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
