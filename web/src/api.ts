export type Kind = 'desk' | 'room'
export type Status = 'free' | 'busy' | 'mine'
export type Floor = { id: number; name: string }
export type Slot = { floor_id: number; date: string; start: string; end: string }
export type Resource = {
  id: string; name: string; floor_id: number; kind: Kind; zone: string; capacity: number
  x: number; y: number; width: number; height: number; status: Status
}
export type Booking = Slot & {
  id: string; resource_id: string; name: string; kind: Kind; status: 'active' | 'cancelled'
}
export type Proposal = Slot & { resource_id: string }
export type Message = { role: 'user' | 'assistant'; content: string }
export type SearchContext = { date: string | null; min_capacity?: number | null }
  | (Slot & { kind: Kind; zone: string | null; min_capacity?: number | null })
export type ChatReply = { message: string; proposal: Proposal | null; search_context?: SearchContext | null }

export class ApiError extends Error {
  constructor(public status: number, public detail?: string) {
    super(detail || `HTTP ${status}`)
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${path}`, options)
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new ApiError(response.status, typeof error?.detail === 'string' ? error.detail : undefined)
  }
  if (response.status === 204) return undefined as T
  return response.json()
}

export const api = {
  floors: () => request<Floor[]>('booking/floors'),
  availability: (slot: Slot, signal: AbortSignal) => {
    const query = new URLSearchParams({ ...slot, floor_id: String(slot.floor_id) })
    return request<Resource[]>(`booking/availability?${query}`, { signal })
  },
  bookings: () => request<Booking[]>('booking/bookings'),
  confirm: ({ floor_id: _, ...selection }: Proposal, key: string) => request<Booking>('booking/bookings', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(selection),
  }),
  cancel: (id: string) => request<void>(`booking/bookings/${id}`, { method: 'DELETE' }),
  chat: (message: string, floor_id: number, history: Message[], search_context: SearchContext | null) => request<ChatReply>('chat/suggestions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, floor_id, history, search_context }), signal: AbortSignal.timeout(48_000),
  }),
}

const moscow = 'Europe/Moscow'

export function todayInMoscow(at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: moscow, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(at)
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function startsInPast(slot: Pick<Slot, 'date' | 'start'>, now = Date.now()) {
  return Date.parse(`${slot.date}T${slot.start}:00+03:00`) < now
}

export function formatDay(day: string) {
  return new Intl.DateTimeFormat('ru-RU', { timeZone: moscow, day: 'numeric', month: 'long' })
    .format(new Date(`${day}T12:00:00+03:00`))
}

export function slotKey(slot: Slot) {
  return `${slot.floor_id}/${slot.date}/${slot.start}/${slot.end}`
}
