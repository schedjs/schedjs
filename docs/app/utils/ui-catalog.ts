/**
 * Pure view-model builder for the /ui registry catalog page (task:5619).
 * Reads the generated catalog shape (docs/public/ui/r/registry.json) and adds
 * install commands + item page links, so the page needs zero manual sync.
 */
export interface RegistryCatalogRecord {
  name: string
  type?: string
  title?: string
  description?: string
  version?: string
  docs?: string
}

export interface RegistryCatalog {
  name?: string
  homepage?: string
  version?: string
  items?: RegistryCatalogRecord[]
}

export interface UiCatalogItem {
  name: string
  title: string
  description: string
  type: string
  version: string
  reactRecordUrl: string
  vueRecordUrl: string
  installReact: string
  installVue: string
  docsPath: string
}

export interface UiCatalogOptions {
  recordBaseUrl?: string
  docsPathBase?: string
}

const DEFAULT_RECORD_BASE = 'https://schedjs.github.io/schedjs/ui/r'
const DEFAULT_DOCS_BASE = '/docs/ui'

export function buildUiCatalog(
  catalog: RegistryCatalog,
  options: UiCatalogOptions = {},
): UiCatalogItem[] {
  const recordBase = (options.recordBaseUrl ?? DEFAULT_RECORD_BASE).replace(/\/+$/, '')
  const docsBase = (options.docsPathBase ?? DEFAULT_DOCS_BASE).replace(/\/+$/, '')
  const items = Array.isArray(catalog?.items) ? catalog.items : []
  return items
    .filter((item) => typeof item?.name === 'string' && item.name.length > 0)
    .map((item) => {
      const reactRecordUrl = `${recordBase}/${item.name}.json`
      const vueRecordUrl = `${recordBase}/vue/${item.name}.json`
      return {
        name: item.name,
        title: item.title ?? item.name,
        description: item.description ?? '',
        type: item.type ?? 'registry:component',
        version: item.version ?? '',
        reactRecordUrl,
        vueRecordUrl,
        installReact: `npx shadcn@latest add ${reactRecordUrl}`,
        installVue: `npx shadcn@latest add ${vueRecordUrl}`,
        docsPath: `${docsBase}/${item.name}`,
      }
    })
}
