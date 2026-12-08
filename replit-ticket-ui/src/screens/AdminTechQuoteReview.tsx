import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { TicketIdFields } from '../components/TicketIdFields'
import { getRequestWorkflow, mrAdminApproveTechQuote } from '../lib/ticket-api'

export function AdminTechQuoteReview() {
  const [requestId, setRequestId] = useState('')
  const [expectedVersion, setExpectedVersion] = useState('1')
  const [versionId, setVersionId] = useState('')
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve')
  const [reason, setReason] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const { data, error: err } = await mrAdminApproveTechQuote(
      Number(requestId),
      Number(versionId),
      decision,
      reason,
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
        <h2>Admin — Tech Quote Review</h2>
        <p>Approve or reject technician compensation (landlord still blind).</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <TicketIdFields
          requestId={requestId}
          expectedVersion={expectedVersion}
          onRequestId={setRequestId}
          onExpectedVersion={setExpectedVersion}
        />
        <label>
          Price version ID
          <input type="number" value={versionId} onChange={(e) => setVersionId(e.target.value)} required />
        </label>
        <label>
          Decision
          <select value={decision} onChange={(e) => setDecision(e.target.value as 'approve' | 'reject')}>
            <option value="approve">approve</option>
            <option value="reject">reject</option>
          </select>
        </label>
        <label>
          Reason
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
        </label>
        <button type="submit" disabled={loading}>
          Submit review
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
