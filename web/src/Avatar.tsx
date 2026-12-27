import type { Account } from './client'
import first from './qt/head_1.jpg'
import second from './qt/head_2.jpg'
import third from './qt/head_3.jpg'
import fourth from './qt/head_4.jpg'
import fifth from './qt/head_5.jpg'

const portraits = [first, second, third, fourth, fifth]

export function Avatar({ person }: { person: Account }) {
  return <img className="avatar" src={person.avatarPreview ?? portraits[person.portrait ?? person.id % portraits.length]} alt="" />
}
