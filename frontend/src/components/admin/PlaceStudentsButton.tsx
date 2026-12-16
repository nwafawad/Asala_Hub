'use client';

import React from 'react';
import { useI18n } from '@/context/I18nContext';
import type { AdminUserRead } from '@/types/admin';

export type PlacementStudent = Pick<AdminUserRead, 'id' | 'full_name' | 'email'>;
export type PlaceStudents = (students: PlacementStudent[]) => void;

interface Props {
  created: (PlacementStudent & Pick<AdminUserRead, 'role'>)[];
  onPlaceStudents?: PlaceStudents;
  onClose: () => void;
}

export function PlaceStudentsButton({ created, onPlaceStudents, onClose }: Props) {
  const { t } = useI18n();
  if (!onPlaceStudents) return null;
  const students = created.filter(user => user.role === 'student');
  if (!students.length) return null;

  return (
    <button
      type="button"
      className="min-h-11 px-4 py-2 rounded-xl border border-primary bg-primary/10 text-xs font-semibold text-primary hover:bg-primary/15"
      onClick={() => {
        // Never carry temporary credentials or the recovery key into another view.
        onPlaceStudents(students.map(({ id, full_name, email }) => ({ id, full_name, email })));
        onClose();
      }}
    >
      {t.placement.placeCreated} ({students.length})
    </button>
  );
}
