import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import type { AvatarCache } from './avatars'
import type { Account } from './client'
import first from './qt/head_1.jpg'
import second from './qt/head_2.jpg'
import third from './qt/head_3.jpg'
import fourth from './qt/head_4.jpg'
import fifth from './qt/head_5.jpg'

const portraits = [first, second, third, fourth, fifth]

export const Avatars = createContext<AvatarCache | undefined>(undefined)

export function Avatar({ person }: { person: Account }) {
  const cache = useContext(Avatars)
  const url = person.relation !== 'inactive' && !person.avatarPreview ? person.avatarUrl : undefined
  const subscribe = useCallback((listener: () => void) =>
    cache && url ? cache.subscribe(url, listener) : () => {}, [cache, url, person.relation])
  const image = useSyncExternalStore(subscribe, () => url ? cache?.current(url) : undefined)
  const src = person.avatarPreview ?? image ?? portraits[person.portrait ?? 0] ?? first
  return <img className="avatar" src={src} alt="" />
}
