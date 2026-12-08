type Props = {
  loading?: boolean
  error?: string | null
  result?: unknown
  title?: string
}

export function ResultPanel({ loading, error, result, title = 'Result' }: Props) {
  return (
    <div className="result-panel">
      <h3>{title}</h3>
      {loading && <p className="muted">Calling RPC…</p>}
      {error && <pre className="error-block">{error}</pre>}
      {result !== undefined && result !== null && (
        <pre className="json-block">{JSON.stringify(result, null, 2)}</pre>
      )}
    </div>
  )
}
