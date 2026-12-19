import { EXAMPLES, LANGUAGE_LABELS } from '../constants'

type ExampleLangFilter = 'all' | 'c' | 'cpp' | 'zig' | 'rust'

const LANG_FILTERS: { id: ExampleLangFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'c', label: 'C' },
  { id: 'cpp', label: 'C++' },
  { id: 'zig', label: 'Zig' },
  { id: 'rust', label: 'Rust' },
]

interface ExamplesSidebarProps {
  onClose: () => void
  langFilter: ExampleLangFilter
  onLangFilterChange: (filter: ExampleLangFilter) => void
  currentCode: string
  onLoadExample: (exampleKey: string) => void
}

export function ExamplesSidebar({
  onClose,
  langFilter,
  onLangFilterChange,
  currentCode,
  onLoadExample,
}: ExamplesSidebarProps) {
  return (
    <aside id="examples-sidebar" className="sidebar" aria-label="Examples">
      <div className="sidebar-section">
        <div className="sidebar-title">
          Examples
          <button type="button" className="sidebar-close" onClick={onClose} aria-label="Close examples" title="Close examples">×</button>
        </div>
        <div className="language-filter">
          {LANG_FILTERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`language-filter-btn${langFilter === id ? ' active' : ''}`}
              aria-pressed={langFilter === id}
              onClick={() => onLangFilterChange(id)}
            >{label}</button>
          ))}
        </div>
        <div className="example-list">
          {Object.entries(EXAMPLES)
            .filter(([, ex]) => langFilter === 'all' || ex.language === langFilter)
            .map(([key, ex]) => (
            <button
              key={key}
              className={`example-item${currentCode === ex.code ? ' active' : ''}`}
              onClick={() => onLoadExample(key)}
            >
              <div>
                <span className="example-name">{ex.name}</span>
                {langFilter === 'all' && ex.language !== 'c' && (
                  <span className={`example-lang ${ex.language}`}>
                    {LANGUAGE_LABELS[ex.language]}
                  </span>
                )}
              </div>
              <span className="example-desc">{ex.description}</span>
            </button>
          ))}
        </div>
      </div>
    </aside>
  )
}

export type { ExampleLangFilter }
