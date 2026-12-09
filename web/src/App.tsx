import { ArrowUpRight, CalendarCheck, CalendarDays, Check, CircleAlert, Clock3, DoorOpen, LayoutGrid, LoaderCircle,
  MapPin, MousePointer2, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, formatDay, slotKey, startsInPast, todayInMoscow, type Booking, type Floor,
  type Proposal, type Resource, type Slot } from './api'
import { Chat } from './Chat'
import { FloorPlan, Legend } from './FloorPlan'

type Selected = { proposal: Proposal; key: string; via: 'plan' | 'chat' }
type PlanState = { key: string; revision: number; resources: Resource[]; error: boolean }
type Notice = { type: 'success' | 'error'; text: string; inChat?: boolean }
const chatOfferKey = 'mesta.chat.offer.v1'
const pastMessage = 'Начало интервала уже прошло. Выберите будущее время по Москве.'

function initialSlot(now: number): Slot {
  const slot = { floor_id: 1, date: todayInMoscow(new Date(now)), start: '10:00', end: '11:00' }
  if (startsInPast(slot, now)) slot.date = todayInMoscow(new Date(now + 86_400_000))
  return slot
}

function readChatOffer(): Selected | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(chatOfferKey) ?? 'null') as Selected | null
    return saved?.via === 'chat' && saved.proposal?.resource_id && saved.key ? saved : null
  } catch {
    return null
  }
}

function sameProposal(first: Proposal, second: Proposal) {
  return first.resource_id === second.resource_id && slotKey(first) === slotKey(second)
}

export function App() {
  const [view, setView] = useState<'plan' | 'bookings'>('plan')
  const [now, setNow] = useState(Date.now)
  const [slot, setSlot] = useState(() => initialSlot(now))
  const [floors, setFloors] = useState<Floor[]>([])
  const [boot, setBoot] = useState<'loading' | 'ready' | 'error'>('loading')
  const [bootAttempt, setBootAttempt] = useState(0)
  const [revision, setRevision] = useState(0)
  const [plan, setPlan] = useState<PlanState | null>(null)
  const [selected, setSelected] = useState<Selected | null>(null)
  const [chatOffer, setChatOffer] = useState(readChatOffer)
  const [bookings, setBookings] = useState<Booking[]>([])
  const [bookingsState, setBookingsState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [retryKey, setRetryKey] = useState<string | null>(null)
  const [mutation, setMutation] = useState<string | null>(null)
  const [cancellation, setCancellation] = useState<Booking | null>(null)
  const [cancelError, setCancelError] = useState(false)
  const activeMutation = useRef(false)
  const bookingsRequest = useRef(0)
  const selectionCard = useRef<HTMLElement>(null)
  const scrollToSelection = useRef(false)
  const cancelDialog = useRef<HTMLDialogElement>(null)
  const keepBooking = useRef<HTMLButtonElement>(null)

  const planKey = slotKey(slot)
  const valid = Boolean(slot.date && slot.start && slot.end && slot.start < slot.end)
  const today = todayInMoscow(new Date(now))
  const past = valid && startsInPast(slot, now)
  const quietDeskDay = startsInPast({ date: today, start: '10:00' }, now) ? 'завтра' : 'сегодня'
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
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const dialog = cancelDialog.current
    if (!dialog) return
    if (cancellation && !dialog.open) {
      dialog.showModal()
      keepBooking.current?.focus()
    } else if (!cancellation && dialog.open) {
      dialog.close()
    }
  }, [cancellation])

  useEffect(() => {
    try { sessionStorage.setItem(chatOfferKey, JSON.stringify(chatOffer)) } catch {
      // The offer remains available in the active page when storage is disabled.
    }
  }, [chatOffer])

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
    if (startsInPast(slot)) {
      setNow(Date.now())
      return
    }
    scrollToSelection.current = true
    setNotice(null)
    const proposal = { ...slot, resource_id: resource.id }
    setSelected({ proposal, key: chatOffer && sameProposal(chatOffer.proposal, proposal) ? chatOffer.key : crypto.randomUUID(), via: 'plan' })
  }

  function showProposal(proposal: Proposal) {
    const { resource_id, floor_id, date, start, end } = proposal
    const next = { floor_id, date, start, end }
    const target: Selected = {
      proposal: { ...next, resource_id },
      key: selected && sameProposal(selected.proposal, proposal) ? selected.key : crypto.randomUUID(),
      via: 'chat',
    }
    scrollToSelection.current = false
    setSlot(next)
    setSelected(target)
    setChatOffer(target)
    setNotice(null)
    setView('plan')
    refreshPlan()
  }

  function startChatSearch() {
    setChatOffer(null)
    setSelected(current => current?.via === 'chat' ? null : current)
    setNotice(current => current?.inChat ? null : current)
  }

  async function confirm(inChat = false) {
    const target = inChat ? chatOffer : selected
    if (!target || (!inChat && !availableChoice) || activeMutation.current) return
    const { proposal, key } = target
    if (startsInPast(proposal) && key !== retryKey) {
      setNow(Date.now())
      setNotice({ type: 'error', inChat, text: pastMessage })
      return
    }
    function clearConfirmedChoice() {
      setSelected(current => current && sameProposal(current.proposal, proposal) ? null : current)
      setChatOffer(current => current && sameProposal(current.proposal, proposal) ? null : current)
    }
    activeMutation.current = true
    setMutation(inChat ? 'confirm-chat' : 'confirm')
    setNotice(null)
    try {
      const booking = await api.confirm(proposal, key)
      setRetryKey(null)
      setNotice({ type: 'success', inChat, text: booking.status === 'cancelled'
        ? 'Это подтверждение относится к отменённой брони. Выберите место снова.'
        : `Бронь подтверждена: ${booking.name}, ${formatDay(booking.date)}, ${booking.start}–${booking.end}.` })
      clearConfirmedChoice()
      refreshPlan()
      void loadBookings()
    } catch (error) {
      if (error instanceof ApiError && error.detail === 'resource_taken') {
        setRetryKey(null)
        setNotice({ type: 'error', inChat, text: inChat
          ? 'Это место только что заняли. Попросите помощника подобрать другое.'
          : 'Это место только что заняли. Выберите другое после обновления плана.' })
        clearConfirmedChoice()
        refreshPlan()
      } else if (error instanceof ApiError && error.detail === 'booking_in_past') {
        setRetryKey(null)
        setNow(Date.now())
        setNotice({ type: 'error', inChat, text: pastMessage })
      } else {
        setRetryKey(key)
        setNotice({ type: 'error', inChat, text: inChat
          ? 'Не удалось подтвердить бронь. Нажмите «Забронировать» ещё раз.'
          : 'Не удалось подтвердить бронь. Можно повторить тот же запрос.' })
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
    setCancelError(false)
    try {
      await api.cancel(booking.id)
      setBookings(current => current.map(item => item.id === booking.id ? { ...item, status: 'cancelled' } : item))
      setCancellation(null)
      setNotice({ type: 'success', text: `Бронь «${booking.name}» отменена. Интервал снова доступен.` })
      refreshPlan()
      void loadBookings()
    } catch {
      setCancelError(true)
    } finally {
      activeMutation.current = false
      setMutation(null)
    }
  }

  return <>
    <header className="site-header">
      <div className="bar">
        <button type="button" className="brand" onClick={() => setView('plan')} aria-label="Места — на план офиса">
          <img src="/mesta.svg" alt="" width="38" height="38" /> <span>места</span>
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
        <div><h1>{view === 'plan' ? 'Бронирование рабочего места' : 'Мои брони'}</h1>
          <p>{view === 'plan' ? 'Выберите рабочий стол или переговорную на плане офиса.' : 'Просматривайте и отменяйте брони из этого браузера.'}</p>
        </div>
        <span className="timezone"><Clock3 size={15} /> Москва, МСК (UTC+3)</span>
      </div>

      {notice && !notice.inChat && <div className={`notice ${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>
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
              <label className="date-field">Дата<input type="date" min={today} value={slot.date} disabled={Boolean(mutation)} onChange={event => updateSlot({ date: event.target.value })} /></label>
              <label>Начало<input type="time" value={slot.start} disabled={Boolean(mutation)} onChange={event => updateSlot({ start: event.target.value })} /></label>
              <label>Конец<input type="time" value={slot.end} disabled={Boolean(mutation)} onChange={event => updateSlot({ end: event.target.value })} /></label>
            </div>
            <div className="map-area" aria-busy={loading}>
              <FloorPlan key={slot.floor_id} floor={slot.floor_id} resources={resources} selected={availableChoice?.id}
                readOnly={past} onSelect={select} />
              {loading && <div className="map-overlay" role="status"><LoaderCircle className="spin" size={19} /> Проверяем доступность…</div>}
              {(boot === 'error' || currentPlan?.error) && <div className="map-overlay" role="alert">
                <CircleAlert size={19} /> Не удалось загрузить доступность
                <button type="button" className="secondary" onClick={refreshPlan}><RefreshCw size={14} /> Повторить</button>
              </div>}
              {!valid && <div className="map-overlay" role="status">Выберите дату и время: окончание должно быть позже начала.</div>}
            </div>
            {past && <p className="empty-plan" role="status">{pastMessage}</p>}
            {!past && currentPlan && !currentPlan.error && free.length === 0 && <p className="empty-plan" role="status">
              {resources.length ? 'На этот интервал все места заняты. Попробуйте другое время или этаж.' : 'На этом этаже пока нет ресурсов.'}
            </p>}
            <div className="plan-footer"><Legend />{!past && <span>Нажмите на свободное место</span>}</div>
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
                disabled={Boolean(mutation)} onClick={() => {
                  setCancelError(false)
                  setCancellation(booking)
                }}>Отменить</button>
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
              <button className="primary booking-action" type="button"
                disabled={Boolean(mutation) || (past && selected.key !== retryKey)} onClick={() => void confirm()}>
                {mutation === 'confirm' ? <><LoaderCircle size={16} className="spin" /> Сохраняем бронь…</> : <><CalendarCheck size={16} /> Забронировать</>}
              </button>
            </div> : <div className="selection-empty">
              <MousePointer2 size={23} />
              <p>{selected && loading ? 'Проверяем выбранное место…' : selected && currentPlan && !currentPlan.error
                ? 'Место недоступно на выбранное время. Выберите другое на плане.'
                : 'Выберите свободное место на плане, чтобы увидеть детали.'}</p>
            </div>}
          </section>
          <Chat floor={slot.floor_id} busy={Boolean(mutation)} confirming={mutation === 'confirm-chat'} quietDeskDay={quietDeskDay}
            offer={chatOffer ? { proposal: chatOffer.proposal,
              name: resources.find(resource => resource.id === chatOffer.proposal.resource_id)?.name,
              expired: startsInPast(chatOffer.proposal, now) && chatOffer.key !== retryKey,
            } : undefined}
            notice={notice?.inChat ? notice : undefined} onSearch={startChatSearch} onProposal={showProposal}
            onConfirm={() => void confirm(true)} />
        </aside>
      </div>
    </main>
    <dialog ref={cancelDialog} className="cancel-dialog" aria-labelledby="cancel-title" aria-describedby="cancel-details"
      onCancel={event => {
        event.preventDefault()
        if (!activeMutation.current) setCancellation(null)
      }}>
      {cancellation && <>
        <h2 id="cancel-title">Отменить бронь?</h2>
        <div id="cancel-details">
          <strong>{cancellation.name}</strong>
          <p>{cancellation.floor_id} этаж · {formatDay(cancellation.date)} · {cancellation.start}–{cancellation.end} МСК</p>
        </div>
        <p>Место снова станет доступно на этот интервал.</p>
        {cancelError && <p className="notice error" role="alert">Не удалось отменить бронь. Попробуйте ещё раз.</p>}
        <div className="cancel-actions">
          <button ref={keepBooking} type="button" className="secondary" disabled={Boolean(mutation)}
            onClick={() => setCancellation(null)}>Оставить бронь</button>
          <button type="button" className="danger" disabled={Boolean(mutation)} onClick={() => void cancel(cancellation)}>
            {mutation === cancellation.id ? 'Отменяем…' : 'Да, отменить'}
          </button>
        </div>
      </>}
    </dialog>
  </>
}
