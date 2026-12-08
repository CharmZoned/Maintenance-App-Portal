import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { TicketIdFields } from '../components/TicketIdFields'
import { getRequestWorkflow, mrScheduleVisit } from '../lib/ticket-api'

function defaultWindowStart() {
  const d = new Date()
  d.setMinutes(0, 0, 0)
  d.setHours(d.getHours() + 24)
  return d.toISOString().slice(0, 16)
}

function defaultWindowEnd() {
  const d = new Date()
  d.setMinutes(0, 0, 0)
  d.setHours(d.getHours() + 26)
  return d.toISOString().slice(0, 16)
}

export function AdminSchedule() {
  const [requestId, setRequestId] = useState('')
  const [expectedVersion, setExpectedVersion] = useState('1')
  const [windowStart, setWindowStart] = useState(defaultWindowStart)
  const [windowEnd, setWindowEnd] = useState(defaultWindowEnd)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const startIso = new Date(windowStart).toISOString()
    const endIso = new Date(windowEnd).toISOString()
    const { data, error: err } = await mrScheduleVisit(
      Number(requestId),
      startIso,
      endIso,
      { expectedVersion: Number(expectedVersion) },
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
        <h2>Admin Schedule</h2>
        <p>Schedule or reschedule a visit window.</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <TicketIdFields
          requestId={requestId}
          expectedVersion={expectedVersion}
          onRequestId={setRequestId}
          onExpectedVersion={setExpectedVersion}
        />
        <div className="field-row">
          <label>
            Window start
            <input
              type="datetime-local"
              value={windowStart}
              onChange={(e) => setWindowStart(e.target.value)}
              required
            />
          </label>
          <label>
            Window end
            <input
              type="datetime-local"
              value={windowEnd}
              onChange={(e) => setWindowEnd(e.target.value)}
              required
            />
          </label>
        </div>
        <button type="submit" disabled={loading}>
          Schedule visit
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
