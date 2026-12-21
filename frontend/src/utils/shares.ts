import { API_BASE } from '../constants/config'

// Only in this page's memory. Never export these capabilities with a report.
const managed = new Map<string, { revokeToken: string; expiresAt: number }>()

export function rememberShare({ id, revokeToken, expiresAt }: { id: string; revokeToken: string; expiresAt: number }) {
  if (/^[0-9a-f]{32}$/.test(id) && /^[0-9a-f]{64}$/.test(revokeToken) && Number.isFinite(expiresAt))
    managed.set(id, { revokeToken, expiresAt })
}

export function activeShares() {
  return Array.from(managed, ([id, { expiresAt }]) => ({ id, expiresAt }))
    .filter(link => link.expiresAt > Date.now())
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
