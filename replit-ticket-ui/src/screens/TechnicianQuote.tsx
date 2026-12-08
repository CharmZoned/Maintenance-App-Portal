import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { TicketIdFields } from '../components/TicketIdFields'
import { getRequestWorkflow, mrTechnicianSubmitQuote, type QuoteLine } from '../lib/ticket-api'
import { supabase } from '../lib/supabase'

export function TechnicianQuote() {
  const [requestId, setRequestId] = useState('')
  const [expectedVersion, setExpectedVersion] = useState('1')
  const [description, setDescription] = useState('Labor')
  const [amountCents, setAmountCents] = useState('10000')
  const [kind, setKind] = useState('labor')
  const [note, setNote] = useState('')
  const [scopeText, setScopeText] = useState('')
  const [photoIds, setPhotoIds] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function uploadPhotoIfNeeded(): Promise<number[]> {
    const ids = photoIds
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number)
      .filter((n) => !Number.isNaN(n))

    if (!file) return ids

    // Stub upload path — Replit agent can wire to maintenance-photos + MaintenanceRequestPhotos
    const path = `quotes/${requestId}/${crypto.randomUUID()}-${file.name}`
    const { error: upErr } = await supabase.storage.from('maintenance-photos').upload(path, file)
    if (upErr) throw new Error(`Photo upload failed: ${upErr.message}`)
    return ids
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    try {
      const lines: QuoteLine[] = [
        {
          kind,
          description,
          amount_cents: Number(amountCents),
          markup_applies: kind !== 'labor',
        },
      ]
      const ids = await uploadPhotoIfNeeded()
      const { data, error: err } = await mrTechnicianSubmitQuote(
        Number(requestId),
        lines,
        note,
        ids,
        scopeText,
        { expectedVersion: Number(expectedVersion) },
      )
      if (err) {
        setError(err.message)
        setLoading(false)
        return
      }
      const wf = await getRequestWorkflow(Number(requestId))
      setResult({ mutation: data, workflow: wf.data, uploadedFile: file?.name ?? null })
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : String(ex))
    }
    setLoading(false)
  }

  return (
    <section className="screen">
      <header className="screen-header">
        <h2>Technician Quote</h2>
        <p>Lines, notes, and optional photo/video for <code>mr_technician_submit_quote</code>.</p>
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
            Line kind
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="labor">labor</option>
              <option value="materials">materials</option>
              <option value="other">other</option>
            </select>
          </label>
          <label>
            Amount (cents)
            <input type="number" value={amountCents} onChange={(e) => setAmountCents(e.target.value)} required />
          </label>
        </div>
        <label>
          Line description
          <input value={description} onChange={(e) => setDescription(e.target.value)} required />
        </label>
        <label>
          Scope text
          <textarea value={scopeText} onChange={(e) => setScopeText(e.target.value)} rows={2} />
        </label>
        <label>
          Notes
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        </label>
        <label>
          Existing photo IDs (comma-separated)
          <input value={photoIds} onChange={(e) => setPhotoIds(e.target.value)} placeholder="12,34" />
        </label>
        <label>
          Quote photo / video
          <input
            type="file"
            accept="image/*,video/mp4,video/quicktime,video/webm"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </label>
        <button type="submit" disabled={loading}>
          Submit quote
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
