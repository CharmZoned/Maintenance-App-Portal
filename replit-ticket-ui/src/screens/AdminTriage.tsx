import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { TicketIdFields } from '../components/TicketIdFields'
import { getRequestWorkflow, mrOfferTechnician, mrTriage } from '../lib/ticket-api'

const PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'] as const

const CATEGORIES = [
  'Plumbing',
  'Electrical',
  'Heating / AC',
  'Appliance',
  'Pest control',
  'Locks / keys / doors',
  'Windows',
  'Roof / leaks',
  'Mold / water damage',
  'Exterior / yard',
  'General repair',
  'Other',
] as const

export function AdminTriage() {
  const [requestId, setRequestId] = useState('')
  const [expectedVersion, setExpectedVersion] = useState('1')
  const [priority, setPriority] = useState<string>('Normal')
  const [category, setCategory] = useState<string>(CATEGORIES[0])
  const [staffId, setStaffId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)

    let version = Number(expectedVersion)
    const triage = await mrTriage(Number(requestId), priority, category, {
      expectedVersion: version,
    })
    if (triage.error) {
      setLoading(false)
      setError(triage.error.message)
      return
    }
    version = Number((triage.data as { row_version?: number } | null)?.row_version ?? version)

    let offer: unknown = null
    if (staffId.trim()) {
      const offered = await mrOfferTechnician(Number(requestId), Number(staffId), {
        expectedVersion: version,
      })
      if (offered.error) {
        setLoading(false)
        setError(offered.error.message)
        return
      }
      offer = offered.data
      version = Number((offered.data as { row_version?: number } | null)?.row_version ?? version)
    }

    const wf = await getRequestWorkflow(Number(requestId))
    setLoading(false)
    setResult({
      triage: triage.data,
      offer,
      workflow: wf.data,
      workflowError: wf.error?.message,
      nextExpectedVersion: version,
    })
  }

  return (
    <section className="screen">
      <header className="screen-header">
        <h2>Admin Triage</h2>
        <p>
          Set priority/category via <code>mr_triage</code>, then optionally offer a technician via{' '}
          <code>mr_offer_technician</code>.
        </p>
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
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label>
          Category
          <select value={category} onChange={(e) => setCategory(e.target.value)} required>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label>
          Offer technician staff ID (optional)
          <input
            type="number"
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
            placeholder="Staff.id for quote path"
          />
        </label>
        <button type="submit" disabled={loading}>
          Triage{staffId.trim() ? ' + offer' : ''}
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
