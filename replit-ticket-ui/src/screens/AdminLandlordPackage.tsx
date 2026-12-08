import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { TicketIdFields } from '../components/TicketIdFields'
import { getRequestWorkflow, mrAdminPackageLandlordQuote } from '../lib/ticket-api'

export function AdminLandlordPackage() {
  const [requestId, setRequestId] = useState('')
  const [expectedVersion, setExpectedVersion] = useState('1')
  const [versionId, setVersionId] = useState('')
  const [markupBps, setMarkupBps] = useState('1500')
  const [markupFlatCents, setMarkupFlatCents] = useState('')
  const [note, setNote] = useState('')
  const [scopeLandlord, setScopeLandlord] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const { data, error: err } = await mrAdminPackageLandlordQuote(
      Number(requestId),
      Number(versionId),
      {
        markupBps: markupBps === '' ? null : Number(markupBps),
        markupFlatCents: markupFlatCents === '' ? null : Number(markupFlatCents),
        note,
        scopeLandlord,
      },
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
        <h2>Admin — Landlord Package</h2>
        <p>Admin sets margin (<code>markup_bps</code>) before landlord sees a price.</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <TicketIdFields
          requestId={requestId}
          expectedVersion={expectedVersion}
          onRequestId={setRequestId}
          onExpectedVersion={setExpectedVersion}
        />
        <label>
          Tech quote version ID
          <input type="number" value={versionId} onChange={(e) => setVersionId(e.target.value)} required />
        </label>
        <div className="field-row">
          <label>
            Markup (bps)
            <input
              type="number"
              value={markupBps}
              onChange={(e) => setMarkupBps(e.target.value)}
              placeholder="1500 = 15%"
            />
          </label>
          <label>
            Flat margin (cents, optional)
            <input
              type="number"
              value={markupFlatCents}
              onChange={(e) => setMarkupFlatCents(e.target.value)}
            />
          </label>
        </div>
        <label>
          Landlord scope
          <textarea value={scopeLandlord} onChange={(e) => setScopeLandlord(e.target.value)} rows={2} />
        </label>
        <label>
          Note
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        </label>
        <button type="submit" disabled={loading}>
          Package &amp; send
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
