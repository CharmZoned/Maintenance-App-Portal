import { FormEvent, useEffect, useState } from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'
import { isV2Enabled } from './lib/feature-flag'
import { TicketCreate } from './screens/TicketCreate'
import { AdminTriage } from './screens/AdminTriage'
import { TechnicianQuote } from './screens/TechnicianQuote'
import { AdminTechQuoteReview } from './screens/AdminTechQuoteReview'
import { AdminLandlordPackage } from './screens/AdminLandlordPackage'
import { LandlordApproval } from './screens/LandlordApproval'
import { AdminSchedule } from './screens/AdminSchedule'
import { WorkerExecute } from './screens/WorkerExecute'
import { AdminVerifyClose } from './screens/AdminVerifyClose'
import { TicketChat } from './screens/TicketChat'
import { WorkflowInspector } from './screens/WorkflowInspector'

type ScreenId =
  | 'inspector'
  | 'create'
  | 'triage'
  | 'tech-quote'
  | 'tech-review'
  | 'landlord-package'
  | 'landlord-approval'
  | 'schedule'
  | 'execute'
  | 'verify-close'
  | 'chat'

const SCREENS: { id: ScreenId; label: string; roles: string[] }[] = [
  { id: 'inspector', label: 'Workflow', roles: ['admin', 'worker', 'maintenance', 'landlord', 'tenant'] },
  { id: 'create', label: 'Create Ticket', roles: ['admin', 'landlord', 'tenant'] },
  { id: 'triage', label: 'Admin Triage', roles: ['admin'] },
  { id: 'tech-quote', label: 'Tech Quote', roles: ['admin', 'worker', 'maintenance'] },
  { id: 'tech-review', label: 'Tech Quote Review', roles: ['admin'] },
  { id: 'landlord-package', label: 'Landlord Package', roles: ['admin'] },
  { id: 'landlord-approval', label: 'Landlord Approval', roles: ['admin', 'landlord'] },
  { id: 'schedule', label: 'Schedule', roles: ['admin'] },
  { id: 'execute', label: 'Worker Execute', roles: ['admin', 'worker', 'maintenance'] },
  { id: 'verify-close', label: 'Verify & Close', roles: ['admin'] },
  { id: 'chat', label: 'Ticket Chat', roles: ['admin'] },
]

function roleFromUser(user: User | null): string {
  const claims = (user?.app_metadata ?? {}) as Record<string, unknown>
  const role =
    (claims.role as string | undefined) ??
    (claims.user_role as string | undefined) ??
    ((user?.user_metadata as Record<string, unknown> | undefined)?.role as string | undefined)
  return role ?? 'unknown'
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState<string | null>(null)
  const [authBusy, setAuthBusy] = useState(false)
  const [screen, setScreen] = useState<ScreenId>('inspector')
  const [v2, setV2] = useState<{ enabled: boolean; detail?: string; source: string } | null>(null)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setAuthReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) {
      setV2(null)
      return
    }
    let cancelled = false
    isV2Enabled().then((flag) => {
      if (!cancelled) setV2(flag)
    })
    return () => {
      cancelled = true
    }
  }, [session])

  async function onSignIn(e: FormEvent) {
    e.preventDefault()
    setAuthBusy(true)
    setAuthError(null)
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    setAuthBusy(false)
    if (error) setAuthError(error.message)
  }

  async function onSignOut() {
    await supabase.auth.signOut()
  }

  if (!authReady) {
    return (
      <div className="app-shell">
        <p className="muted">Loading session…</p>
      </div>
    )
  }

  if (!session) {
    return (
      <div className="app-shell auth-shell">
        <div className="auth-card">
          <p className="brand">Ticket UI</p>
          <h1>Sign in</h1>
          <p className="muted">Same Supabase Auth project as the portal. Staging only.</p>
          <form className="stack-form" onSubmit={onSignIn}>
            <label>
              Email
              <input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </label>
            {authError && <p className="error-text">{authError}</p>}
            <button type="submit" disabled={authBusy}>
              {authBusy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        </div>
      </div>
    )
  }

  const role = roleFromUser(session.user)
  const visible = SCREENS.filter((s) => s.roles.includes(role) || role === 'unknown' || role === 'admin')
  const flagOff = v2 !== null && v2.source === 'rpc' && !v2.enabled
  const flagUnknown = v2 !== null && v2.source === 'unknown'
  const mutationsBlocked = flagOff

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="brand">Ticket UI</p>
          <p className="muted small">
            {session.user.email} · role <strong>{role}</strong>
            {v2 && (
              <>
                {' '}
                · v2{' '}
                <strong className={v2.enabled ? 'ok' : 'warn'}>
                  {v2.enabled ? 'ON' : 'OFF'}
                </strong>{' '}
                <span className="muted">({v2.source}{v2.detail ? `: ${v2.detail}` : ''})</span>
              </>
            )}
          </p>
        </div>
        <button type="button" className="ghost" onClick={onSignOut}>
          Sign out
        </button>
      </header>

      {mutationsBlocked && (
        <div className="banner warn-banner">
          <strong>Workflow v2 is off.</strong> Mutations will return FEATURE_OFF until{' '}
          <code>Settings.maintenance_workflow_v2_enabled</code> is true. Read models still work.
        </div>
      )}
      {flagUnknown && (
        <div className="banner warn-banner">
          <strong>Could not read the v2 flag.</strong> {v2?.detail}. Mutations may still work if the
          server switch is on — try an action and look for FEATURE_OFF.
        </div>
      )}

      <div className="layout">
        <nav className="side-nav" aria-label="Ticket screens">
          <p className="nav-label">Screens</p>
          {visible.map((s) => (
            <button
              key={s.id}
              type="button"
              className={screen === s.id ? 'nav-item active' : 'nav-item'}
              onClick={() => setScreen(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>
        <main className="main-pane">
          {screen === 'inspector' && <WorkflowInspector />}
          {screen === 'create' && <TicketCreate />}
          {screen === 'triage' && <AdminTriage />}
          {screen === 'tech-quote' && <TechnicianQuote />}
          {screen === 'tech-review' && <AdminTechQuoteReview />}
          {screen === 'landlord-package' && <AdminLandlordPackage />}
          {screen === 'landlord-approval' && <LandlordApproval />}
          {screen === 'schedule' && <AdminSchedule />}
          {screen === 'execute' && <WorkerExecute />}
          {screen === 'verify-close' && <AdminVerifyClose />}
          {screen === 'chat' && <TicketChat />}
        </main>
      </div>
    </div>
  )
}
