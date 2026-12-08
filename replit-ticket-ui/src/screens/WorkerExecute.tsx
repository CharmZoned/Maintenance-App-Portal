import { FormEvent, useState } from 'react'
import { ResultPanel } from '../components/ResultPanel'
import { TicketIdFields } from '../components/TicketIdFields'
import {
  getRequestWorkflow,
  mrHold,
  mrMarkWorkComplete,
  mrResume,
  mrStartWork,
} from '../lib/ticket-api'

type Action = 'start' | 'hold' | 'resume' | 'complete'

export function WorkerExecute() {
  const [requestId, setRequestId] = useState('')
  const [expectedVersion, setExpectedVersion] = useState('1')
  const [action, setAction] = useState<Action>('start')
  const [holdKind, setHoldKind] = useState<'parts' | 'access' | 'other'>('parts')
  const [holdNote, setHoldNote] = useState('')
  const [completeNotes, setCompleteNotes] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<unknown>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setResult(null)
    const base = { expectedVersion: Number(expectedVersion) }
    const id = Number(requestId)

    let data = null
    let err: Error | null = null

    if (action === 'start') {
      ;({ data, error: err } = await mrStartWork(id, base))
    } else if (action === 'hold') {
      ;({ data, error: err } = await mrHold(id, holdKind, holdNote, null, base))
    } else if (action === 'resume') {
      ;({ data, error: err } = await mrResume(id, base))
    } else {
      ;({ data, error: err } = await mrMarkWorkComplete(id, completeNotes, null, base))
    }

    if (err) {
      setLoading(false)
      setError(err.message)
      return
    }
    const wf = await getRequestWorkflow(id)
    setLoading(false)
    setResult({ mutation: data, workflow: wf.data })
  }

  return (
    <section className="screen">
      <header className="screen-header">
        <h2>Worker Execute</h2>
        <p>Start, hold, resume, or mark work complete.</p>
      </header>
      <form className="stack-form" onSubmit={onSubmit}>
        <TicketIdFields
          requestId={requestId}
          expectedVersion={expectedVersion}
          onRequestId={setRequestId}
          onExpectedVersion={setExpectedVersion}
        />
        <label>
          Action
          <select value={action} onChange={(e) => setAction(e.target.value as Action)}>
            <option value="start">start work</option>
            <option value="hold">hold</option>
            <option value="resume">resume</option>
            <option value="complete">mark complete</option>
          </select>
        </label>
        {action === 'hold' && (
          <>
            <label>
              Hold kind
              <select value={holdKind} onChange={(e) => setHoldKind(e.target.value as typeof holdKind)}>
                <option value="parts">parts</option>
                <option value="access">access</option>
                <option value="other">other</option>
              </select>
            </label>
            <label>
              Note
              <textarea value={holdNote} onChange={(e) => setHoldNote(e.target.value)} rows={2} />
            </label>
          </>
        )}
        {action === 'complete' && (
          <label>
            Completion notes (money-free)
            <textarea value={completeNotes} onChange={(e) => setCompleteNotes(e.target.value)} rows={3} />
          </label>
        )}
        <button type="submit" disabled={loading}>
          Run action
        </button>
      </form>
      <ResultPanel loading={loading} error={error} result={result} />
    </section>
  )
}
