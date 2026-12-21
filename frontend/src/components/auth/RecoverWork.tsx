'use client';

import React, { useRef, useState } from 'react';
import { useAuth, type LoginRecovery } from '@/context/AuthContext';
import { useI18n } from '@/context/I18nContext';
import type { IndexedDBUser } from '@/lib/db';

type Props = {
  recovery?: LoginRecovery;
  onSuccess?: (role: IndexedDBUser['role']) => void;
  onClose: (failed?: boolean) => void;
};

export function RecoverWork({ recovery, onSuccess, onClose }: Props) {
  const { recoverWork } = useAuth();
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);

  async function submit(skip: boolean) {
    if (busy) return;
    setBusy(true);
    setPassword('');
    setError('');
    try {
      if (recovery) {
        const result = await recovery.finish(skip ? undefined : password);
        if (result.success) return onSuccess?.(result.role);
        if (result.error !== 'INCORRECT_PREVIOUS') return onClose(true);
      } else if (await recoverWork(password)) return onClose();
      setError(t.auth.previousWrong);
      field.current?.focus();
    } catch {
      setError(t.auth.recoveryError);
    } finally {
      setBusy(false);
    }
  }

  return <form className="grid gap-3 text-sm" onSubmit={event => {
    event.preventDefault();
    return submit(false);
  }}>
    <p id="recovery-help">{t.auth.recoveryHelp}</p>
    <label htmlFor="previous-password" className="font-semibold">{t.auth.previousPassword}</label>
    <input ref={field} type="password" id="previous-password" autoFocus required readOnly={busy}
      autoComplete="off" dir="ltr" aria-describedby="recovery-help" aria-invalid={!!error}
      className="rounded-xl border border-border bg-background p-3 focus:ring-2 focus:ring-primary"
      value={password} onChange={event => setPassword(event.target.value)} />
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <button disabled={busy} className="min-h-11 rounded-xl bg-primary text-primary-foreground disabled:opacity-60">
      {t.auth.recoverWork}
    </button>
    {recovery && <button type="button" disabled={busy} onClick={() => submit(true)}
      className="min-h-11 font-semibold text-primary">{t.auth.recoverLater}</button>}
    <button type="button" disabled={busy} className="min-h-11" onClick={() => onClose()}>
      {recovery ? t.auth.backToLogin : t.ui.close}
    </button>
  </form>;
}
