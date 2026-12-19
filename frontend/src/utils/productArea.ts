export type ProductArea = 'analyze' | 'profiles' | 'comparisons' | 'workloads' | 'experiments' | 'binary' | 'lab' | 'latency'

export function productHref(area: ProductArea) {
  const url = new URL(window.location.href)
  if (area === 'analyze') url.searchParams.delete('view')
  else url.searchParams.set('view', area)
  return `${url.pathname}${url.search}${url.hash}`
}
