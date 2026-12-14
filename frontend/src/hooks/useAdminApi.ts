'use client';

import { useCallback } from 'react';
import { api } from '@/lib/api';
import { db } from '@/lib/db';
import {
  AdminUserRead,
  AdminUserDetail,
  AdminUserCreatePayload,
  AdminUserCreateResponse,
  BulkUserImportResponse,
  PasswordResetResponse,
  SuspendResponse,
  AdminDashboardStats,
  AuditEventRead,
  AdminHealthResponse,
} from '@/types/admin';

/**
 * Admin console API.
 *
 * Every call goes to the server and rejects on failure. Admin actions change
 * server state (accounts, sessions, passwords), so there is no meaningful
 * offline fallback: reporting a local "success" would tell an administrator
 * that an account was suspended or a password was set when it was not.
 * Callers show the error with `extractErrorMessage()`.
 */
export function useAdminApi() {
  const getUsers = useCallback(
    async (params?: { role?: string; status?: string; search?: string; skip?: number; limit?: number }) => {
      const searchParams = new URLSearchParams();
      if (params?.role) searchParams.append('role', params.role);
      if (params?.status) searchParams.append('status', params.status);
      if (params?.search) searchParams.append('search', params.search);
      if (params?.skip) searchParams.append('skip', String(params.skip));
      if (params?.limit) searchParams.append('limit', String(params.limit));

      const queryStr = searchParams.toString();
      const res = await api.get<AdminUserRead[]>(`/admin/users${queryStr ? `?${queryStr}` : ''}`);
      return res.data;
    },
    []
  );

  const getUserDetail = useCallback(async (userId: string) => {
    const res = await api.get<AdminUserDetail>(`/admin/users/${userId}`);
    return res.data;
  }, []);

  const resetPassword = useCallback(
    async (userId: string, body: { mode: 'generate' | 'custom'; custom_password?: string }) => {
      const res = await api.post<PasswordResetResponse>(`/admin/users/${userId}/reset-password`, body);
      return res.data;
    },
    []
  );

  const suspendUser = useCallback(async (userId: string) => {
    const res = await api.post<SuspendResponse>(`/admin/users/${userId}/suspend`);
    // Keep the local directory cache in step with the server once it confirms.
    await db.users.update(userId, { status: 'suspended' }).catch(() => undefined);
    return res.data;
  }, []);

  const reactivateUser = useCallback(async (userId: string) => {
    const res = await api.post<{ status: string; message: string }>(`/admin/users/${userId}/reactivate`);
    await db.users.update(userId, { status: 'active' }).catch(() => undefined);
    return res.data;
  }, []);

  const forceLogout = useCallback(async (userId: string) => {
    const res = await api.post<{ status: string; message: string }>(`/admin/users/${userId}/force-logout`);
    return res.data;
  }, []);

  const getDashboardStats = useCallback(async () => {
    const res = await api.get<AdminDashboardStats>('/admin/dashboard-stats');
    return res.data;
  }, []);

  const getAuditEvents = useCallback(async (limit = 50) => {
    const res = await api.get<AuditEventRead[]>(`/admin/audit-events?limit=${limit}`);
    return res.data;
  }, []);

  const getHealth = useCallback(async () => {
    const res = await api.get<AdminHealthResponse>('/admin/health');
    return res.data;
  }, []);

  const createUser = useCallback(async (payload: AdminUserCreatePayload) => {
    const res = await api.post<AdminUserCreateResponse>('/admin/users', payload);
    const createdUser = res.data.user;
    if (createdUser) {
      await db.users
        .put({
          id: createdUser.id,
          email: createdUser.email.trim().toLowerCase(),
          fullName: createdUser.full_name,
          role: createdUser.role,
          status: createdUser.status,
          preferredLanguage: (createdUser.preferred_language as 'en' | 'ar') || 'en',
        })
        .catch(() => undefined);
    }
    return res.data;
  }, []);

  const bulkImportUsers = useCallback(async (file: File, recoveryKey: string) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('recovery_key', recoveryKey);
    const res = await api.post<BulkUserImportResponse>('/admin/users/bulk-import', formData, {
      timeout: 120_000,
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
    return res.data;
  }, []);

  return {
    getUsers,
    getUserDetail,
    createUser,
    bulkImportUsers,
    resetPassword,
    suspendUser,
    reactivateUser,
    forceLogout,
    getDashboardStats,
    getAuditEvents,
    getHealth,
  };
}
