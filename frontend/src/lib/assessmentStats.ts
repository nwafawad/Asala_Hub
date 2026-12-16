import { isAssignmentModule, type CachedModule, type CachedSubmission } from './db';
import { hasConfirmedGrade } from './offline';
import type { RosterStudent } from './roster';

// Saving a local grade queues an edit to an already received answer. Its score
// remains provisional until a server receipt confirms the applied revision.
function submitted(row: CachedSubmission) {
  return row.syncStatus === 'synced' ||
    ((row.syncStatus === 'pending' || row.syncStatus === 'failed') &&
      !!row.pendingId && (row.version ?? 0) > 0 && row.score != null);
}

export function assessmentStats(courseId: string, students: RosterStudent[], modules: CachedModule[],
  submissions: CachedSubmission[]) {
  const eligible = new Map(students.map(student => [student.student_id, student]));
  const assignments = new Map(modules.filter(item => item.courseId === courseId && isAssignmentModule(item))
    .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
    .map(item => [item.assignmentId ?? item.id,
      { item, answers: new Map<string, CachedSubmission>(), unattributed: new Set<string>() }]));

  for (const sub of submissions) {
    const assignment = assignments.get(sub.assignmentId);
    if (!assignment || sub.syncStatus === 'draft' ||
        (assignment.item.assessmentGeneration ?? 0) !== (sub.assessmentGeneration ?? 0)) continue;
    // An older offline copy without an identity may belong to anyone on the
    // register. It cannot count as submitted, nor prove that work is missing.
    if (!sub.studentId) {
      if (submitted(sub)) assignment.unattributed.add(sub.id);
      continue;
    }
    if (!eligible.has(sub.studentId)) continue;
    const old = assignment.answers.get(sub.studentId);
    if (!old || (submitted(sub) && !submitted(old)) ||
        (submitted(sub) === submitted(old) && (sub.version ?? 0) > (old.version ?? 0))) {
      assignment.answers.set(sub.studentId, sub);
    }
  }

  return [...assignments.values()].map(({ item, answers, unattributed }) => {
    const rows = [...answers.values()];
    const confirmed = rows.filter(submitted);
    const grades = confirmed.filter(hasConfirmedGrade);
    const total = grades.reduce((sum, sub) => sum + sub.score! * 100 / (sub.maxScore || 100), 0);
    return {
      item, rows, eligible: eligible.size, submitted: confirmed.length, graded: grades.length,
      average: grades.length ? Math.round(total / grades.length * 10) / 10 : undefined,
      missing: eligible.size - confirmed.length, unattributed: unattributed.size,
      missingStudents: () => [...eligible.values()].filter(student => {
        const answer = answers.get(student.student_id);
        return !answer || !submitted(answer);
      }),
    };
  });
}
