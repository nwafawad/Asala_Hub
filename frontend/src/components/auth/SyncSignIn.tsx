'use client';

import React, { useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useI18n } from '@/context/I18nContext';
import { Modal } from '@/components/ui/Modal';

export function SyncSignIn({ onClose }: { onClose: () => void }) {
  const { user, reconnect } = useAuth();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const password = String(new FormData(form).get('password') ?? '');
    form.reset();
    setBusy(true);
    setError('');
    const result = await reconnect(password);
    if (result === 'ok') return;
    setBusy(false);
    setError({
      invalid: t.auth.invalidCredentials,
      unavailable: t.syncStatus.unavailable,
      suspended: t.auth.suspended,
      mismatch: t.syncStatus.mismatch,
      password_changed: t.syncStatus.passwordChanged,
    }[result]);
  }

  return <Modal isOpen onClose={onClose} title={t.syncStatus.signIn} description={t.syncStatus.signInHelp}>
    <form onSubmit={submit} className="grid gap-4">
      <bdi className="text-sm break-all">{user?.email}</bdi>
      <label className="grid gap-2 text-sm">
        {t.auth.passwordLabel}
        <input type="password" name="password" autoComplete="current-password" required
          disabled={busy} dir="ltr" className="rounded-lg border border-border bg-background p-3" />
      </label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <button disabled={busy} className="rounded-lg bg-primary p-3 text-primary-foreground disabled:opacity-60">
        {busy ? t.auth.signingIn : t.syncStatus.signIn}
      </button>
      <button type="button" onClick={onClose} className="p-2 text-sm">{t.syncStatus.later}</button>
    </form>
  </Modal>;
}
