'use client';

import React from 'react';
import { useI18n } from '@/context/I18nContext';
import { AssessmentFilters, AssignmentSummary, useAssessmentReports } from './AssessmentReports';

export const PerformanceDashboard: React.FC = () => {
  const { t } = useI18n();
  const labels = t.educator.analytics;
  const data = useAssessmentReports();
  return (
    <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-5">
      <header className="space-y-2 rounded-2xl border border-border bg-card p-5 shadow-xs">
        <h2 className="font-heading text-2xl font-bold">{labels.title}</h2>
        <p className="text-sm text-muted-foreground">{labels.subtitle} {labels.pending}</p>
      </header>
      <AssessmentFilters data={data} />
      {data.failed ? <p role="alert">{t.educator.gradeBook.failed}</p> :
        data.loading ? <p role="status">{t.educator.gradeBook.loading}</p> :
        data.current && (data.visible.length
          ? data.visible.map(report => <AssignmentSummary key={report.item.id} report={report}
            certainty={data.missingCertainty(report)} />)
          : <p className="text-sm text-muted-foreground">{labels.empty}</p>)}
    </div>
  );
};
