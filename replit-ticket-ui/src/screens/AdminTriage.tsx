import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { TicketIdFields } from '../components/TicketIdFields'
import { getRequestWorkflow, mrTriage } from '../lib/ticket-api'

export function AdminTriage() {
  const [requestId, setRequestId] = useState('')
  const [expectedVersion, setExpectedVersion] = useState('1')
  const [priority, setPriority] = useState('normal')
  const [category, setCategory] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const { data, error: err } = await mrTriage(
      Number(requestId),
      priority,
      category,
      { expectedVersion: Number(expectedVersion) },
    )
    if (err) {
      setLoading(false)
      setError(err.message)
      return
    }
    const wf = await getRequestWorkflow(Number(requestId))
    setLoading(false)
    setResult({ mutation: data, workflow: wf.data, workflowError: wf.error?.message })
  }

  return (
    <section className="screen">
      <header className="screen-header">
        <h2>Admin Triage</h2>
        <p>Set priority and category via <code>mr_triage</code>.</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <TicketIdFields
          requestId={requestId}
          expectedVersion={expectedVersion}
          onRequestId={setRequestId}
          onExpectedVersion={setExpectedVersion}
        />
        <label>
          Priority
          <select value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="low">low</option>
            <option value="normal">normal</option>
            <option value="high">high</option>
            <option value="urgent">urgent</option>
          </select>
        </label>
        <label>
          Category
          <input value={category} onChange={(e) => setCategory(e.target.value)} required />
        </label>
        <button type="submit" disabled={loading}>
          Triage
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
