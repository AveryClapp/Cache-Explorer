const paths = {
  analyze: 'M8 6l-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',
  compare: 'M4 4v16m16-16v16M4 8h11M4 16h7m5 0h4',
  cpu: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  refresh: 'M4 11a8 8 0 1 1 2 7M4 5v6h6',
  tune: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z',
  book: 'M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14',
  share: 'M10 14l4-4m-2-3 2-2a4 4 0 0 1 6 6l-3 3m-5 3-2 2a4 4 0 0 1-6-6l3-3',
  play: 'M6 4l13 8-13 8Z',
  command: 'M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3H9Z',
  chart: 'M4 19v-5m5 5V6m6 13V3m5 16v-9',
}

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" className="tool-icon" width="16" height="16" viewBox="0 0 24 24" fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}
