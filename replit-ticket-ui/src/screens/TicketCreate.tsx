import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { createTicket } from '../lib/ticket-api'

/** Create a Ticket — no priority field (admin sets priority at triage). */
export function TicketCreate() {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState('')
  const [unitId, setUnitId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const { data, error: err } = await createTicket({
      title,
      description,
      category: category || undefined,
      unitId: unitId ? Number(unitId) : null,
    })
    setLoading(false)
    if (err) setError(err.message)
    else setResult(data)
  }

  return (
    <section className="screen">
      <header className="screen-header">
        <h2>Create Ticket</h2>
        <p>No priority — admins set priority during triage.</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label>
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} required rows={4} />
        </label>
        <label>
          Category
          <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="plumbing, electrical…" />
        </label>
        <label>
          Unit ID (optional)
          <input type="number" value={unitId} onChange={(e) => setUnitId(e.target.value)} />
        </label>
        <button type="submit" disabled={loading}>
          Create Ticket
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
