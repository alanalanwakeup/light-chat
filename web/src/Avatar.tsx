import type { Account } from './client'

const portraits = [
  ['#aadbd2', '#42536a', 'cat'],
  ['#f8d5bb', '#fff5e7', 'cat'],
  ['#b9d3ed', '#a4704a', 'bear'],
  ['#e4d0f2', '#fffdf7', 'rabbit'],
  ['#c5dfb4', '#ed9753', 'cat'],
  ['#f3c9cd', '#574351', 'bear'],
  ['#f2df9f', '#fff5e7', 'bear'],
]

export function Avatar({ person }: { person: Account }) {
  const [sky, coat, animal] = portraits[person.id % portraits.length]
  const ink = coat === '#42536a' || coat === '#574351' ? '#fff' : '#382c2c'
  return (
    <svg className="avatar" viewBox="0 0 48 48" aria-hidden="true">
      <rect width="48" height="48" fill={sky} />
      <g fill={coat}>
        {animal === 'bear' ? <>
          <circle cx="12" cy="18" r="7" /><circle cx="36" cy="18" r="7" />
        </> : animal === 'rabbit' ? <>
          <ellipse cx="16" cy="16" rx="5" ry="14" /><ellipse cx="32" cy="16" rx="5" ry="14" />
        </> : <path d="M7 29 8 11Q8 8 11 10L23 19H26L37 10Q40 8 40 11L41 29Z" />}
        <ellipse cx="24" cy="31" rx="18" ry="16" />
        <circle cx="24" cy="53" r="16" />
      </g>
      <g fill={ink}>
        <ellipse cx="16" cy="29" rx="1.6" ry="2.2" />
        <ellipse cx="32" cy="29" rx="1.6" ry="2.2" />
        <path d="M21.7 31.5Q24 30 26.3 31.5L24 34Z" />
      </g>
      <path d="M20 35Q22 37 24 34Q26 37 28 35" fill="none" stroke={ink} strokeLinecap="round" />
      <path d="M11 34h3m20 0h3" stroke="#fa9084" strokeWidth="3" strokeLinecap="round" opacity=".75" />
    </svg>
  )
}
