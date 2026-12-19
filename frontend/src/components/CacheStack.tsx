import { useId, useState } from 'react'
import { capacity } from '../constants/options'
import './CacheStack.css'

type CacheLevel = { sizeKB: number; associativity: number; lineSize: number; misses?: number }
const tiers = ['L1 data', 'L2 cache', 'L3 cache']

/** Exploded view of the data path. Bank outlines are schematic, dimensions are model values. */
export function CacheStack({ levels }: { levels: CacheLevel[] }) {
  const id = useId()
  const [selection, select] = useState(0)
  const active = levels[selection] ? selection : 0
  if (!levels.length) return null
  const { sizeKB, lineSize, associativity, misses } = levels[active]
  const sets = sizeKB * 1024 / (lineSize * associativity)
  const pitch = levels.length === 3 ? 78 : 101
  const top = levels.length === 3 ? 48 : 80

  return (
    <figure className="cache-stack" aria-label="Data cache hierarchy">
      <div className="stack-body">
        <svg viewBox="0 0 440 278" aria-hidden="true" className="stack-art">
          <defs>
            <pattern id={id} width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M1 1h8v8H1z" fill="currentColor" fillOpacity=".19" stroke="currentColor" strokeOpacity=".5" strokeWidth=".5" />
            </pattern>
            <g id={id+'-die'} stroke="currentColor" strokeLinejoin="round">
              <path d="M-100 0v11L0 61l100-50V0" fill="var(--void)" />
              <path d="M-100 0v11L0 61V50z" fill="currentColor" fillOpacity=".32" />
              <path d="M100 0v11L0 61V50z" fill="currentColor" fillOpacity=".13" />
              <path d="M-100 0L0-50 100 0 0 50z" fill="var(--void)" />
              <path d="M-100 0L0-50 100 0 0 50z" fill="currentColor" fillOpacity=".13" />
              <g transform="matrix(1 .5 -1 .5 0 -50)">
                <path d="M5 5h90v90H5z" fill="none" strokeWidth=".6" />
                {[8,52].map(x => [8,52].map(y => (
                  <rect key={x+'-'+y} x={x} y={y} width="40" height="40" fill={`url(#${id})`} strokeWidth=".75" />
                )))}
                <path d="M50 1v98M1 50h98" strokeDasharray="2 2" />
              </g>
              <path d="M-91 10l82 41m18 0 82-41" strokeWidth="4" strokeDasharray="1 4" opacity=".85" />
            </g>
          </defs>
          {levels.map((_, i) => levels.length - 1 - i).map(i => {
            const y = top + i * pitch
            const scale = .8 + i * .1
            return (
              <g key={i} transform={`translate(122 ${y})`} className={`tier-${i}${active === i ? ' selected' : ''}`}
                onClick={() => select(i)}>
                {i > 0 && <path d={`M-70 9v-${pitch}M0 44v-${pitch}M70 9v-${pitch}`} fill="none" stroke="currentColor" opacity=".6" strokeDasharray="3 4" />}
                <use href={'#'+id+'-die'} transform={`scale(${scale})`} />
                <path d={`M${100*scale} 5H120l10-10h24`} fill="none" stroke="currentColor" />
                <circle cx="154" cy="-5" r="3" fill="currentColor" />
              </g>
            )
          })}
        </svg>
        {levels.map((level, i) => (
          <button key={i} className={`tier-${i} stack-label`} style={{top: `${100*(top + i*pitch - 5)/278}%`}}
            aria-pressed={active === i} onClick={() => select(i)}>
            <strong>{tiers[i]}</strong>
            <span>{capacity(level.sizeKB)}</span>
            {level.misses != null && <small>{level.misses.toLocaleString()} misses</small>}
          </button>
        ))}
      </div>
      <figcaption aria-live="polite">
        <strong className={`tier-${active}`}>{tiers[active]}</strong>
        <span>{Number.isInteger(Math.log2(sets)) ? `${sets.toLocaleString()} sets` : 'Invalid set count'}</span>
        <span>{associativity}-way</span>
        <span>{lineSize} B lines</span>
        {misses != null && <span className="tier-count">{misses.toLocaleString()} misses</span>}
      </figcaption>
    </figure>
  )
}
