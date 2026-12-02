import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SuccessNotice } from "@/components/patterns/success-notice";
import { PASSWORD_MIN_LENGTH } from "@/lib/password-policy";
import { SectionCard } from "./section-card";

/** Password & sign-in: the current Auth password change and recovery flows. */
export function AccountSecuritySection({ email }: { email: string }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [resetErr, setResetErr] = useState<string | null>(null);

  async function updatePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwMsg(null);
    setPwErr(null);
    if (!currentPassword) {
      setPwErr("Enter your current password.");
      return;
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setPwErr(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    setPwBusy(true);
    try {
      // Stub: prove current password via sign-in (not Auth reauthenticate()).
      // See docs/ops/auth-password-policy.md — Account password change stub.
      const { error: signErr } = await supabase.auth.signInWithPassword({ email, password: currentPassword });
      if (signErr) {
        if (signErr.code === "invalid_credentials") throw new Error("Current password is incorrect.");
        throw new Error(signErr.message);
      }
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      setCurrentPassword("");
      setNewPassword("");
      setPwMsg("Password updated.");
    } catch (err) {
      setPwErr((err as Error).message);
    } finally {
      setPwBusy(false);
    }
  }

  async function sendResetLink() {
    setResetBusy(true);
    setResetMsg(null);
    setResetErr(null);
    try {
      const redirectTo = `${window.location.origin}/reset-password`;
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
      setResetMsg(`We sent a reset link to ${email}.`);
    } catch (err) {
      setResetErr((err as Error).message);
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <SectionCard title="Password & sign-in" description={`You sign in with ${email}.`}>
      <form onSubmit={updatePassword} className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">Password</h3>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="acct-current-pw" className="text-xs font-medium text-muted-foreground">
            Current password
          </label>
          <Input
            id="acct-current-pw"
            className="h-11"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="acct-new-pw" className="text-xs font-medium text-muted-foreground">
            New password
          </label>
          <Input
            id="acct-new-pw"
            className="h-11"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            minLength={PASSWORD_MIN_LENGTH}
            required
          />
          <p className="text-xs text-muted-foreground">At least {PASSWORD_MIN_LENGTH} characters.</p>
        </div>
        {pwErr ? (
          <p role="alert" className="text-sm text-destructive">
            {pwErr}
          </p>
        ) : null}
        {pwMsg ? <SuccessNotice message={pwMsg} /> : null}
        <div>
          <Button type="submit" variant="brand" className="h-11 w-full px-3.5 md:h-9 md:w-auto" disabled={pwBusy}>
            {pwBusy ? "Updating…" : "Update password"}
          </Button>
        </div>
      </form>
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <h3 className="text-sm font-medium">Forgot your current password?</h3>
        <p className="text-xs text-muted-foreground">We'll email you a link to choose a new one.</p>
        {resetErr ? (
          <p role="alert" className="text-sm text-destructive">
            {resetErr}
          </p>
        ) : null}
        {resetMsg ? <SuccessNotice message={resetMsg} /> : null}
        <div>
          <Button
            type="button"
            variant="secondary"
            className="h-11 w-full px-3.5 md:h-9 md:w-auto"
            disabled={resetBusy}
            onClick={() => void sendResetLink()}
          >
            {resetBusy ? "Sending…" : "Email me a reset link"}
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}
