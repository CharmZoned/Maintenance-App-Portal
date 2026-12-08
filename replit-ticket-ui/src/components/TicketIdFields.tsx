type Props = {
  requestId: string
  expectedVersion: string
  onRequestId: (v: string) => void
  onExpectedVersion: (v: string) => void
  showVersion?: boolean
}

export function TicketIdFields({
  requestId,
  expectedVersion,
  onRequestId,
  onExpectedVersion,
  showVersion = true,
}: Props) {
  return (
    <div className="field-row">
      <label>
        Ticket ID
        <input
          type="number"
          value={requestId}
          onChange={(e) => onRequestId(e.target.value)}
          required
        />
      </label>
      {showVersion && (
        <label>
          Expected version
          <input
            type="number"
            value={expectedVersion}
            onChange={(e) => onExpectedVersion(e.target.value)}
            required
          />
        </label>
      )}
    </div>
  )
}
