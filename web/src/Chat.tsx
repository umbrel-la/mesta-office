import { ArrowUp, LoaderCircle, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, type Message, type Proposal } from './api'

type Turn = Message & { error?: boolean }

export function Chat({ floor, onProposal }: { floor: number; onProposal: (proposal: Proposal) => void }) {
  const [messages, setMessages] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const transcript = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight
  }, [messages, pending])

  async function send(text: string) {
    const content = text.trim()
    if (!content || pending) return
    const history = messages.filter(message => !message.error).slice(-8)
      .map(({ role, content }) => ({ role, content }))
    setMessages(current => [...current, { role: 'user', content }])
    setDraft('')
    setPending(true)
    try {
      const reply = await api.chat(content, floor, history)
      setMessages(current => [...current, { role: 'assistant', content: reply.message }])
      if (reply.proposal) onProposal(reply.proposal)
    } catch {
      setMessages(current => [...current, { role: 'assistant', error: true,
        content: 'Подбор сейчас недоступен. Попробуйте ещё раз или выберите место на плане.' }])
    } finally {
      setPending(false)
    }
  }

  return <section className="card chat-card" aria-labelledby="chat-title">
    <div className="side-header">
      <span className="side-icon chat-icon"><Sparkles size={19} /></span>
      <div><h2 id="chat-title">Помощник</h2><p>Подбор мест по запросу</p></div>
      <span className="ai-badge">AI</span>
    </div>
    <div className="chat-body">
      <div className="transcript" ref={transcript} role="log" aria-label="Переписка с помощником">
        <p className="bubble assistant">Опишите, что вам нужно, а я проверю свободные места на плане.</p>
        {messages.map((message, index) => <p key={index} className={`bubble ${message.role}${message.error ? ' failed' : ''}`}>{message.content}</p>)}
        {pending && <p className="bubble assistant"><LoaderCircle className="spin" size={14} /> Проверяю доступность…</p>}
      </div>
      {!messages.length && <div className="suggestion-chips">
        <button type="button" onClick={() => void send('Найди переговорную завтра с 14:00 до 15:00')}>Переговорная завтра ↗</button>
        <button type="button" onClick={() => void send('Найди тихий стол сегодня с 10:00 до 11:00')}>Стол в тихой зоне ↗</button>
      </div>}
      <form className="chat-form" onSubmit={event => { event.preventDefault(); void send(draft) }}>
        <input aria-label="Запрос помощнику" placeholder="Напишите запрос…" value={draft} maxLength={1000}
          onChange={event => setDraft(event.target.value)} />
        <button type="submit" aria-label="Отправить запрос" disabled={!draft.trim() || pending}><ArrowUp size={17} /></button>
      </form>
      <p className="chat-footnote">Бронь появится после вашего подтверждения</p>
    </div>
  </section>
}
