import { ArrowUpRight, CalendarDays, Check, CircleAlert, Clock3, DoorOpen, LayoutGrid, LoaderCircle,
  MapPin, MousePointer2, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, formatDay, slotKey, todayInMoscow, type Booking, type Floor,
  type Proposal, type Resource, type Slot } from './api'
import { Chat } from './Chat'
import { FloorPlan, Legend } from './FloorPlan'

type Selected = { proposal: Proposal; key: string; via: 'plan' | 'chat' }
type PlanState = { key: string; revision: number; resources: Resource[]; error: boolean }
type Notice = { type: 'success' | 'error'; text: string }

export function App() {
  const [view, setView] = useState<'plan' | 'bookings'>('plan')
  const [slot, setSlot] = useState<Slot>(() => ({ floor_id: 1, date: todayInMoscow(), start: '10:00', end: '11:00' }))
  const [floors, setFloors] = useState<Floor[]>([])
  const [boot, setBoot] = useState<'loading' | 'ready' | 'error'>('loading')
  const [bootAttempt, setBootAttempt] = useState(0)
  const [revision, setRevision] = useState(0)
  const [plan, setPlan] = useState<PlanState | null>(null)
  const [selected, setSelected] = useState<Selected | null>(null)
  const [bookings, setBookings] = useState<Booking[]>([])
  const [bookingsState, setBookingsState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [mutation, setMutation] = useState<string | null>(null)
  const activeMutation = useRef(false)
  const bookingsRequest = useRef(0)
  const selectionCard = useRef<HTMLElement>(null)
  const scrollToSelection = useRef(false)

  const planKey = slotKey(slot)
  const valid = Boolean(slot.date && slot.start && slot.end && slot.start < slot.end)
  const currentPlan = plan?.key === planKey && plan.revision === revision ? plan : null
  const loading = boot === 'loading' || (boot === 'ready' && valid && !currentPlan)
  const resources = valid && plan?.key === planKey ? plan.resources : []
  const free = resources.filter(resource => resource.status === 'free')
  const chosen = selected && currentPlan && !currentPlan.error
    ? currentPlan.resources.find(resource => resource.id === selected.proposal.resource_id)
    : undefined
  const availableChoice = chosen?.status === 'free' ? chosen : undefined
  const activeCount = bookings.filter(booking => booking.status === 'active').length

  useEffect(() => {
    const card = selectionCard.current
    if (!scrollToSelection.current || !availableChoice || view !== 'plan' || mutation || !card) return
    scrollToSelection.current = false
    // The workspace stacks the plan above the sidebar at this breakpoint.
    if (!window.matchMedia('(max-width: 820px)').matches) return
    const { top, bottom } = card.getBoundingClientRect()
    if (top >= 0 && bottom <= window.innerHeight) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    card.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'instant' : 'smooth' })
  }, [availableChoice, mutation, selected, view])

  const loadBookings = useCallback(async () => {
    const sequence = ++bookingsRequest.current
    setBookingsState('loading')
    try {
      const result = await api.bookings()
      if (sequence !== bookingsRequest.current) return
      setBookings(result)
      setBookingsState('ready')
    } catch {
      if (sequence === bookingsRequest.current) setBookingsState('error')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    api.floors().then(result => {
      if (cancelled) return
      setFloors(result)
      setBoot('ready')
      void loadBookings()
    }).catch(() => { if (!cancelled) setBoot('error') })
    return () => { cancelled = true }
  }, [bootAttempt, loadBookings])

  useEffect(() => {
    if (boot !== 'ready' || !valid) return
    const controller = new AbortController()
    api.availability(slot, controller.signal).then(result => {
      if (!controller.signal.aborted) setPlan({ key: planKey, revision, resources: result, error: false })
    }).catch(() => {
      if (!controller.signal.aborted) setPlan({ key: planKey, revision, resources: [], error: true })
    })
    return () => controller.abort()
  }, [boot, slot, valid, planKey, revision])

  function refreshPlan() {
    if (boot === 'error') {
      setBoot('loading')
      setBootAttempt(attempt => attempt + 1)
    }
    setRevision(value => value + 1)
  }

  function updateSlot(change: Partial<Slot>) {
    const next = { ...slot, ...change }
    if (slotKey(next) === planKey) return
    scrollToSelection.current = false
    setSlot(next)
    setNotice(null)
    setSelected(selected && next.floor_id === slot.floor_id && next.date && next.start && next.end && next.start < next.end
      ? { proposal: { ...next, resource_id: selected.proposal.resource_id }, key: crypto.randomUUID(), via: 'plan' }
      : null)
  }

  function select(resource: Resource) {
    if (!currentPlan || activeMutation.current || selected?.proposal.resource_id === resource.id) return
    scrollToSelection.current = true
    setNotice(null)
    setSelected({ proposal: { ...slot, resource_id: resource.id }, key: crypto.randomUUID(), via: 'plan' })
  }

  function showProposal(proposal: Proposal) {
    const { resource_id, floor_id, date, start, end } = proposal
    const next = { floor_id, date, start, end }
    scrollToSelection.current = true
    setSlot(next)
    setSelected(current => current?.proposal.resource_id === resource_id && slotKey(current.proposal) === slotKey(next)
      ? { ...current, via: 'chat' }
      : { proposal: { ...next, resource_id }, key: crypto.randomUUID(), via: 'chat' })
    setNotice(null)
    setView('plan')
    refreshPlan()
  }

  async function confirm() {
    if (!selected || !availableChoice || activeMutation.current) return
    const { proposal, key } = selected
    activeMutation.current = true
    setMutation('confirm')
    setNotice(null)
    try {
      const booking = await api.confirm(proposal, key)
      setNotice({ type: 'success', text: booking.status === 'cancelled'
        ? 'Это подтверждение относится к отменённой брони. Выберите место снова.'
        : `Бронь подтверждена: ${booking.name}, ${formatDay(booking.date)}, ${booking.start}–${booking.end}.` })
      setSelected(current => current?.key === key ? null : current)
      refreshPlan()
      void loadBookings()
    } catch (error) {
      if (error instanceof ApiError && error.detail === 'resource_taken') {
        setNotice({ type: 'error', text: 'Это место только что заняли. Выберите другое после обновления плана.' })
        setSelected(current => current?.key === key ? null : current)
        refreshPlan()
      } else {
        setNotice({ type: 'error', text: 'Не удалось подтвердить бронь. Можно повторить тот же запрос.' })
      }
    } finally {
      activeMutation.current = false
      setMutation(null)
    }
  }

  async function cancel(booking: Booking) {
    if (activeMutation.current) return
    activeMutation.current = true
    setMutation(booking.id)
    setNotice(null)
    try {
      await api.cancel(booking.id)
      setBookings(current => current.map(item => item.id === booking.id ? { ...item, status: 'cancelled' } : item))
      setNotice({ type: 'success', text: `Бронь «${booking.name}» отменена. Интервал снова доступен.` })
      refreshPlan()
      void loadBookings()
    } catch {
      setNotice({ type: 'error', text: 'Не удалось отменить бронь. Попробуйте ещё раз.' })
    } finally {
      activeMutation.current = false
      setMutation(null)
    }
  }

  return <>
    <header className="site-header">
      <div className="bar">
        <button type="button" className="brand" onClick={() => setView('plan')} aria-label="Места — на план офиса">
          <img src="/mesta.svg" alt="" width="38" height="38" /> <span>места<span className="brand-dot">.</span></span>
        </button>
        <nav aria-label="Разделы приложения">
          <button type="button" aria-current={view === 'plan' ? 'page' : undefined} onClick={() => setView('plan')}><LayoutGrid size={16} /> План офиса</button>
          <button type="button" aria-current={view === 'bookings' ? 'page' : undefined} onClick={() => setView('bookings')}>
            <CalendarDays size={16} /> Мои брони{activeCount > 0 && <span className="nav-count">{activeCount}</span>}
          </button>
        </nav>
        <span className="guest-tag"><span className="guest-avatar">Г</span> Гостевой режим</span>
      </div>
    </header>

    <main className="page">
      <div className="intro">
        <div><span className="eyebrow"><span /> ПРОСТРАНСТВО ДЛЯ РАБОТЫ</span>
          <h1>{view === 'plan' ? 'Найдите своё место' : 'Мои брони'}<span>.</span></h1>
          <p>{view === 'plan' ? 'Выберите рабочий стол или переговорную на плане офиса.' : 'Просматривайте и отменяйте брони из этого браузера.'}</p>
        </div>
        <span className="timezone"><Clock3 size={15} /> Москва, МСК (UTC+3)</span>
      </div>

      {notice && <div className={`notice ${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>
        {notice.type === 'success' ? <Check size={18} /> : <CircleAlert size={18} />}
        <span>{notice.text}</span><button type="button" aria-label="Закрыть уведомление" onClick={() => setNotice(null)}><X size={16} /></button>
      </div>}

      <div className="workspace">
        <div hidden={view !== 'plan'} className="plan-column">
          <section className="card plan-card" aria-labelledby="plan-title">
            <header className="plan-top">
              <div><h2 id="plan-title">План офиса</h2><p>Доступность на выбранное время</p></div>
              {!loading && currentPlan && !currentPlan.error && <span className="availability-pill"><span /> Свободно {free.length} из {resources.length}</span>}
            </header>
            <div className="filters">
              <fieldset className="floor-field" disabled={Boolean(mutation)}>
                <legend>Этаж</legend>
                <div className="floor-toggle">
                  {(floors.length ? floors : [{ id: 1, name: 'Первый этаж' }, { id: 2, name: 'Второй этаж' }]).map(floor =>
                    <button type="button" key={floor.id} onClick={() => updateSlot({ floor_id: floor.id })}
                      title={floor.name} aria-pressed={slot.floor_id === floor.id}>{floor.id} этаж</button>)}
                </div>
              </fieldset>
              <label className="date-field">Дата<input type="date" value={slot.date} disabled={Boolean(mutation)} onChange={event => updateSlot({ date: event.target.value })} /></label>
              <label>Начало<input type="time" value={slot.start} disabled={Boolean(mutation)} onChange={event => updateSlot({ start: event.target.value })} /></label>
              <label>Конец<input type="time" value={slot.end} disabled={Boolean(mutation)} onChange={event => updateSlot({ end: event.target.value })} /></label>
            </div>
            <div className="map-area" aria-busy={loading}>
              <FloorPlan key={slot.floor_id} floor={slot.floor_id} resources={resources} selected={availableChoice?.id} onSelect={select} />
              {loading && <div className="map-overlay" role="status"><LoaderCircle className="spin" size={19} /> Проверяем доступность…</div>}
              {(boot === 'error' || currentPlan?.error) && <div className="map-overlay" role="alert">
                <CircleAlert size={19} /> Не удалось загрузить доступность
                <button type="button" className="secondary" onClick={refreshPlan}><RefreshCw size={14} /> Повторить</button>
              </div>}
              {!valid && <div className="map-overlay" role="status">Выберите дату и время: окончание должно быть позже начала.</div>}
            </div>
            {currentPlan && !currentPlan.error && free.length === 0 && <p className="empty-plan" role="status">
              {resources.length ? 'На этот интервал все места заняты. Попробуйте другое время или этаж.' : 'На этом этаже пока нет ресурсов.'}
            </p>}
            <div className="plan-footer"><Legend /><span>Нажмите на свободное место</span></div>
          </section>
        </div>

        <div hidden={view !== 'bookings'} className="bookings-column">
          <section className="card bookings-card" aria-label="Список броней">
            {bookingsState === 'loading' && <p className="list-message" role="status"><LoaderCircle size={18} className="spin" /> Загружаем ваши брони…</p>}
            {bookingsState === 'error' && <p className="list-message" role="alert">Не удалось загрузить брони. <button className="secondary" type="button" onClick={() => boot === 'ready' ? void loadBookings() : refreshPlan()}>Повторить</button></p>}
            {bookingsState === 'ready' && !bookings.length && <div className="list-empty">
              <span className="side-icon"><CalendarDays size={23} /></span><h2>У вас пока нет броней</h2>
              <p>Выберите свободный стол или переговорную на плане.</p>
              <button className="primary" type="button" onClick={() => setView('plan')}>Открыть план <ArrowUpRight size={17} /></button>
            </div>}
            {bookings.map(booking => <article key={booking.id} className="booking-row">
              <span className="side-icon">{booking.kind === 'room' ? <DoorOpen size={20} /> : <LayoutGrid size={20} />}</span>
              <div><h3>{booking.name}</h3><p>{booking.floor_id} этаж · {formatDay(booking.date)} · {booking.start}–{booking.end}</p></div>
              {booking.status === 'active' ? <button className="secondary" type="button" aria-label={`Отменить бронь: ${booking.name}`}
                disabled={Boolean(mutation)} onClick={() => void cancel(booking)}>{mutation === booking.id ? 'Отменяем…' : 'Отменить'}</button>
                : <span className="cancelled">Отменена</span>}
            </article>)}
          </section>
        </div>

        <aside className="sidebar">
          <section ref={selectionCard} className="card selection-card" aria-labelledby="selection-title" hidden={view !== 'plan'}>
            <div className="side-header">
              <span className="side-icon"><MapPin size={20} /></span>
              <div><h2 id="selection-title">Выбранное место</h2><p>Детали бронирования</p></div>
            </div>
            {selected && availableChoice ? <div className="selection-details">
              <div className="selection-title"><h3>{availableChoice.name}</h3><button type="button" aria-label="Снять выбор" disabled={Boolean(mutation)} onClick={() => setSelected(null)}><X size={17} /></button></div>
              <p>{availableChoice.kind === 'room' ? `Переговорная · ${availableChoice.capacity} мест` : 'Рабочий стол'} · {availableChoice.floor_id} этаж</p>
              {selected.via === 'chat' && <span className="proposal-tag">Предложение помощника</span>}
              <dl><div><dt><CalendarDays size={15} /> Дата</dt><dd>{formatDay(selected.proposal.date)}</dd></div>
                <div><dt><Clock3 size={15} /> Время</dt><dd>{selected.proposal.start}–{selected.proposal.end} МСК</dd></div></dl>
              <button className="primary" type="button" disabled={Boolean(mutation)} onClick={() => void confirm()}>
                {mutation === 'confirm' ? <><LoaderCircle size={16} className="spin" /> Сохраняем бронь…</> : <>Забронировать <ArrowUpRight size={17} /></>}
              </button>
            </div> : <div className="selection-empty">
              <MousePointer2 size={23} />
              <p>{selected && loading ? 'Проверяем выбранное место…' : selected && currentPlan && !currentPlan.error
                ? 'Место недоступно на выбранное время. Выберите другое на плане.'
                : 'Выберите свободное место на плане, чтобы увидеть детали.'}</p>
            </div>}
          </section>
          <Chat floor={slot.floor_id} onProposal={showProposal} />
        </aside>
      </div>

      <footer className="site-footer"><span>Места · демонстрационный офис</span><span>Два этажа, одно пространство</span></footer>
    </main>
  </>
}
