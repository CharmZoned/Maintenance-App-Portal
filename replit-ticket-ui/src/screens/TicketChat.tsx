import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { TicketIdFields } from '../components/TicketIdFields'
import { getRequestWorkflow, mrTicketChatSend } from '../lib/ticket-api'

const AUDIENCES = [
  { value: 'office', label: 'Office only' },
  { value: 'office_tenant', label: 'Office + tenant' },
  { value: 'office_landlord', label: 'Office + landlord' },
  { value: 'office_worker', label: 'Office + worker' },
  { value: 'office_tenant_landlord', label: 'Office + tenant + landlord' },
  { value: 'office_all_ops', label: 'Full ops set' },
] as const

export function TicketChat() {
  const [requestId, setRequestId] = useState('')
  const [audience, setAudience] = useState<string>(AUDIENCES[0].value)
  const [body, setBody] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const { data, error: err } = await mrTicketChatSend(
      Number(requestId),
      audience,
      body,
      { idempotencyKey: crypto.randomUUID() },
    )
    if (err) {
      setLoading(false)
      setError(err.message)
      return
    }
    const wf = await getRequestWorkflow(Number(requestId))
    setLoading(false)
    setResult({ mutation: data, workflow: wf.data })
  }

  return (
    <section className="screen">
      <header className="screen-header">
        <h2>Ticket Chat</h2>
        <p>Admin-selected audience; server validates participants (idempotency only — no row_version).</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <TicketIdFields
          requestId={requestId}
          expectedVersion=""
          onRequestId={setRequestId}
          onExpectedVersion={() => {}}
          showVersion={false}
        />
        <label>
          Audience
          <select value={audience} onChange={(e) => setAudience(e.target.value)}>
            {AUDIENCES.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Message
          <textarea value={body} onChange={(e) => setBody(e.target.value)} required rows={4} />
        </label>
        <button type="submit" disabled={loading}>
          Send
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
