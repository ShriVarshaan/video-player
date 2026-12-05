import { useEffect, useState } from 'react'
import { STREAM_COPY, type StreamStatus } from '@shared/stream'

const when = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'never')

// Settings → Stream to your phone. Off by default; on, it shows the pairing QR code.
export function StreamSettings({ onError }: { onError: (e: unknown) => void }) {
  const [status, setStatus] = useState<StreamStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    window.api.stream.status({}).then(setStatus).catch(onError)
    return window.api.on('stream.changed', setStatus)
  }, [onError])

  // Notice when the code runs out, so "New code" appears.
  useEffect(() => {
    if (!status?.codeExpiresAt) return
    const id = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [status?.codeExpiresAt])

  async function run(call: Promise<StreamStatus>) {
    setBusy(true)
    try {
      setStatus(await call)
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }

  const expired = status?.codeExpiresAt != null && status.codeExpiresAt <= now
  return (
    <div className="stream-settings">
      <label className="switch-row">
        <input
          type="checkbox"
          role="switch"
          aria-describedby="stream-about"
          checked={status?.enabled ?? false}
          disabled={!status || busy}
          onChange={(e) => void run(window.api.stream.setEnabled({ enabled: e.target.checked }))}
        />
        <span>Stream to your phone</span>
      </label>
      <p id="stream-about" className="muted small">
        Watch your library on your iPhone over your home Wi-Fi. While this is on, Cinewall stays in the tray when you close it and starts with Windows.
      </p>
      {status?.error && (
        <p className="error" role="alert">
          {status.error}
        </p>
      )}
      {status?.enabled && (
        <>
          <div className="stream-pair">
            {status.qrSvg && !expired ? (
              <div className="stream-qr" aria-label="Pairing QR code" role="img" dangerouslySetInnerHTML={{ __html: status.qrSvg }} />
            ) : (
              <div className="stream-qr stream-qr-empty">
                <button type="button" onClick={() => void run(window.api.stream.newCode({}))} disabled={busy}>
                  New code
                </button>
              </div>
            )}
            <div className="stream-steps">
              <p>Scan with your iPhone's Camera, then tap Share → Add to Home Screen.</p>
              {status.address ? (
                <p className="muted small">
                  Address: <span className="stream-address">{status.address}</span>
                </p>
              ) : (
                <p className="muted small">This PC isn't connected to a network.</p>
              )}
              {status.qrSvg && !expired && <p className="muted small">The code works once, for 10 minutes.</p>}
            </div>
          </div>
          <h3>Paired devices</h3>
          {status.devices.length === 0 ? (
            <p className="muted small">None yet.</p>
          ) : (
            <ul className="stream-devices">
              {status.devices.map((d) => (
                <li key={d.id}>
                  <span>{d.name}</span>
                  <span className="muted small">
                    Paired {when(d.pairedAt)} · last used {when(d.lastSeenAt)}
                  </span>
                  <button type="button" onClick={() => void run(window.api.stream.forget({ id: d.id }))} disabled={busy}>
                    Forget
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">{STREAM_COPY.firewall}</p>
        </>
      )}
    </div>
  )
}
