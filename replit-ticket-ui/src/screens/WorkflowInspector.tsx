import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { getRequestWorkflow } from '../lib/ticket-api'

/** Handy read-model probe for any role. */
export function WorkflowInspector() {
  const [requestId, setRequestId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const { data, error: err } = await getRequestWorkflow(Number(requestId))
    setLoading(false)
    if (err) setError(err.message)
    else setResult(data)
  }

  return (
    <section className="screen">
      <header className="screen-header">
        <h2>Workflow Inspector</h2>
        <p>Read <code>get_request_workflow</code> (role-shaped JSON).</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <label>
          Ticket ID
          <input type="number" value={requestId} onChange={(e) => setRequestId(e.target.value)} required />
        </label>
        <button type="submit" disabled={loading}>
          Load workflow
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
