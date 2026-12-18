import { Fragment, useId, useState, useEffect } from 'react'
import type { SelectOption } from '../types'

interface StyledSelectProps {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  /** Accessible name; the visible toolbar labels are not linked to this widget. */
  label?: string
}

export function StyledSelect({
  value,
  options,
  onChange,
  placeholder = 'Select...',
  label,
}: StyledSelectProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const listId = useId()
  const selected = options.findIndex(option => option.value === value)
  const active = isOpen && options[highlightedIndex] ? `${listId}-${highlightedIndex}` : undefined

  const open = () => {
    setHighlightedIndex(Math.max(selected, 0))
    setIsOpen(true)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault()
        open()
      }
      return
    }

    switch (e.key) {
      case 'Escape':
        setIsOpen(false)
        break
      case 'ArrowDown':
        e.preventDefault()
        setHighlightedIndex(prev => Math.min(prev + 1, options.length - 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        setHighlightedIndex(prev => Math.max(prev - 1, 0))
        break
      case 'Enter':
        e.preventDefault()
        if (highlightedIndex >= 0 && highlightedIndex < options.length) {
          onChange(options[highlightedIndex].value)
          setIsOpen(false)
        }
        break
    }
  }

  useEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  return (
    <div
      onBlur={() => setIsOpen(false)}
      aria-controls={isOpen ? listId : undefined}
      aria-activedescendant={active}
      className={`styled-select ${isOpen ? 'open' : ''}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      role="combobox"
      aria-expanded={isOpen}
      aria-haspopup="listbox"
      aria-label={label ?? placeholder}
    >
      <div className="styled-select-trigger" onClick={() => isOpen ? setIsOpen(false) : open()}>
        <span className="styled-select-value">{options[selected]?.label || placeholder}</span>
        <span className="styled-select-arrow" aria-hidden="true">▼</span>
      </div>
      {isOpen && (
        <div id={listId} className="styled-select-dropdown" role="listbox" aria-label={label ?? placeholder}
          onMouseDown={event => event.preventDefault()}>
          {options.map((option, idx) => (
            <Fragment key={option.value}>
              {option.group && option.group !== options[idx - 1]?.group &&
                <div className="styled-select-group-label" role="presentation">{option.group}</div>}
              <div
                id={`${listId}-${idx}`}
                className={`styled-select-option ${idx === selected ? 'selected' : ''} ${idx === highlightedIndex ? 'highlighted' : ''}`}
                onClick={() => { onChange(option.value); setIsOpen(false) }}
                onMouseEnter={() => setHighlightedIndex(idx)}
                role="option"
                aria-selected={idx === selected}
              >
                {idx === selected && <span className="check-mark" aria-hidden="true">✓</span>}
                <span className="option-content">
                  <span className="option-label">{option.label}</span>
                  {option.desc && <span className="option-desc">{option.desc}</span>}
                </span>
              </div>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
