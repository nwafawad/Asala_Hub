'use client';

import React from 'react';
import { useOverlay, type ToastType } from '@/context/OverlayContext';
import { CheckCircle2, AlertTriangle, AlertCircle, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useI18n } from '@/context/I18nContext';

const iconMap: Record<ToastType, React.ReactNode> = {
  success: <CheckCircle2 className="w-5 h-5 text-emerald-500" />,
  warning: <AlertTriangle className="w-5 h-5 text-amber-500" />,
  error: <AlertCircle className="w-5 h-5 text-rose-500 dark:text-rose-400" />,
  info: <Info className="w-5 h-5 text-sky-500" />,
};

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useOverlay();
  const { t } = useI18n();

  // The live region is always mounted so screen readers announce toasts as they arrive (F-12).
  return (
    <section
      aria-label={t.ui.notifications}
      aria-live="polite"
      className="fixed bottom-4 inset-x-4 sm:bottom-5 sm:inset-x-auto sm:end-5 z-50 flex flex-col gap-2 sm:max-w-sm sm:w-full pointer-events-none"
    >
      {toasts.map(toast => (
        <div
          key={toast.id}
          role={toast.type === 'error' ? 'alert' : 'status'}
          className={cn(
            'pointer-events-auto flex items-start gap-3 p-4 rounded-xl border border-border bg-card shadow-lg transition-all transform animate-in slide-in-from-bottom-5 duration-200'
          )}
        >
          <div className="shrink-0 mt-0.5">{iconMap[toast.type]}</div>
          <div className="flex-1">
            <h4 className="text-sm font-semibold text-foreground">{toast.title}</h4>
            {toast.message && (
              <p className="mt-0.5 text-xs text-muted-foreground">{toast.message}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => removeToast(toast.id)}
            aria-label={t.ui.dismissNotification}
            className="shrink-0 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </section>
  );
};
