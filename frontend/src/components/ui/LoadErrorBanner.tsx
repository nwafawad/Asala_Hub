'use client';

import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';

interface LoadErrorBannerProps {
  message: string;
  onRetry?: () => void;
}

/** Inline, announced error for data that failed to load from the server. */
export const LoadErrorBanner: React.FC<LoadErrorBannerProps> = ({ message, onRetry }) => {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <span className="flex items-center gap-2">
        <AlertCircle className="w-4 h-4 shrink-0" />
        {message}
      </span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/30 bg-background text-foreground hover:bg-muted transition-colors cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          {t.ui.retry}
        </button>
      )}
    </div>
  );
};
