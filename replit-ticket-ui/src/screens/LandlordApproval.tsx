import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { getRequestWorkflow, mrLandlordDecide } from '../lib/ticket-api'

export function LandlordApproval() {
  const [approvalId, setApprovalId] = useState('')
  const [requestId, setRequestId] = useState('')
  const [expectedVersion, setExpectedVersion] = useState('1')
  const [decision, setDecision] = useState<'approve' | 'reject' | 'ask' | 'reconsider'>('approve')
  const [note, setNote] = useState('')
  const [targetCents, setTargetCents] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const { data, error: err } = await mrLandlordDecide(
      Number(approvalId),
      decision,
      note || null,
      targetCents === '' ? null : Number(targetCents),
      { expectedVersion: Number(expectedVersion) },
    )
    if (err) {
      setLoading(false)
      setError(err.message)
      return
    }
    let workflow: unknown = null
    if (requestId) {
      const wf = await getRequestWorkflow(Number(requestId))
      workflow = wf.data
    }
    setLoading(false)
    setResult({ mutation: data, workflow })
  }

  return (
    <section className="screen">
      <header className="screen-header">
        <h2>Landlord Approval</h2>
        <p>Landlord sees landlord price only after the package is sent.</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <div className="field-row">
          <label>
            Approval ID
            <input type="number" value={approvalId} onChange={(e) => setApprovalId(e.target.value)} required />
          </label>
          <label>
            Ticket ID (for refetch)
            <input type="number" value={requestId} onChange={(e) => setRequestId(e.target.value)} />
          </label>
          <label>
            Expected version
            <input
              type="number"
              value={expectedVersion}
              onChange={(e) => setExpectedVersion(e.target.value)}
              required
            />
          </label>
        </div>
        <label>
          Decision
          <select
            value={decision}
            onChange={(e) => setDecision(e.target.value as typeof decision)}
          >
            <option value="approve">approve</option>
            <option value="reject">reject</option>
            <option value="ask">ask</option>
            <option value="reconsider">reconsider</option>
          </select>
        </label>
        <label>
          Note
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        </label>
        {decision === 'reconsider' && (
          <label>
            Target cents
            <input type="number" value={targetCents} onChange={(e) => setTargetCents(e.target.value)} required />
          </label>
        )}
        <button type="submit" disabled={loading}>
          Submit decision
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
