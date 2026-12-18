import { HARDWARE_OPTIONS, hardwareLabel } from '../constants'

interface Props {
  selected: string[]
  onToggle: (id: string) => void
  running: boolean
}

export function ComparisonProfiles({ selected, onToggle, running }: Props) {
  return (
    <details className="comparison-profiles">
      <summary>
        <strong>Edit CPUs</strong>
        {selected.map(id => <span key={id}>{hardwareLabel(id)}</span>)}
      </summary>
      <fieldset disabled={running}>
        <legend>Select at least one CPU profile</legend>
        {HARDWARE_OPTIONS.filter(option => option.value !== 'custom').map(({ value, label }) => {
          const checked = selected.includes(value)
          return (
            <label key={value}>
              <input type="checkbox" checked={checked} onChange={() => onToggle(value)}
                disabled={checked && selected.length === 1} />
              {label}
            </label>
          )
        })}
      </fieldset>
    </details>
  )
}
