export interface Credentials {
  email: string
  password: string
}

export interface Account {
  id: number
  name: string
  handle?: string
}

export interface Message {
  id: number
  mine: boolean
  text: string
  time: string
}

export interface Conversation {
  id: number
  peer: Account
  hasHistory?: boolean
  messages: readonly Message[]
}

export interface Session {
  account: Account
  contacts: readonly Account[]
  demo?: boolean
  closed: AbortSignal
  conversations(): Promise<readonly Conversation[]>
  close(): void
}

export interface ChatClient {
  login(credentials: Credentials, signal: AbortSignal): Promise<Session>
}
