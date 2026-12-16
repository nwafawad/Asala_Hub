import React, { useState } from 'react';
import { CourseCountLabel } from './PlacementReport';
import type { PlaceStudents } from './PlaceStudentsButton';
import dynamic from 'next/dynamic';
import { useUserManagement } from '@/hooks/useUserManagement';
import { AdminUserRead, UserRoleType } from '@/types/admin';
import { StatusPill } from '@/components/ui/StatusPill';
import { SkeletonCard } from '@/components/ui/Skeletons';
import { startViewTransition } from '@/lib/view-transition';
import { useI18n } from '@/context/I18nContext';
import { LoadErrorBanner } from '@/components/ui/LoadErrorBanner';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Users,
  GraduationCap,
  BookOpen,
  Search,
  Filter,
  MoreVertical,
  KeyRound,
  UserX,
  UserCheck,
  Eye,
  LogOut,
  RefreshCw,
  UserPlus,
  FileSpreadsheet,
} from 'lucide-react';

const PasswordResetModal = dynamic(() => import('./PasswordResetModal').then(m => m.PasswordResetModal), { ssr: false });
const SuspendConfirmModal = dynamic(() => import('./SuspendConfirmModal').then(m => m.SuspendConfirmModal), { ssr: false });
const UserDetailDrawer = dynamic(() => import('./UserDetailDrawer').then(m => m.UserDetailDrawer), { ssr: false });
const CreateUserModal = dynamic(() => import('./CreateUserModal').then(m => m.CreateUserModal), { ssr: false });
const BulkUserImportModal = dynamic(() => import('./BulkUserImportModal').then(m => m.BulkUserImportModal), { ssr: false });

interface UserTableRowProps {
  u: AdminUserRead;
  activeRoleTab: UserRoleType;
  onSelectDetail: (u: AdminUserRead) => void;
  onResetPassword: (u: AdminUserRead) => void;
  onSuspend: (u: AdminUserRead) => void;
  onReactivate: (u: AdminUserRead) => void;
  onForceLogout: (u: AdminUserRead) => void;
}

const UserTableRow: React.FC<UserTableRowProps> = React.memo(({
  u,
  onSelectDetail,
  onResetPassword,
  onSuspend,
  onReactivate,
  onForceLogout,
}) => {
  const { t } = useI18n();
  return (
    <tr className="hover:bg-muted/30 transition-colors">
      <td className="py-3.5 px-4 font-semibold text-foreground">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-full bg-primary/15 text-primary flex items-center justify-center font-bold text-xs shrink-0 uppercase">
            {u.full_name.charAt(0)}
          </div>
          <div className="flex flex-col min-w-0">
            <span className="truncate">{u.full_name}</span>
            {u.must_change_password && (
              <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                {t.placementReport.resetFlag}
              </span>
            )}
          </div>
        </div>
      </td>

      <td className="py-3.5 px-4 text-muted-foreground font-mono">{u.email}</td>

      <td className="py-3.5 px-4 font-semibold text-foreground">
        <span className="px-2 py-0.5 rounded bg-muted text-[11px] font-mono">
          {u.course_count}
        </span>
      </td>

      <td className="py-3.5 px-4">
        <StatusPill status={u.status === 'active' ? 'synced' : 'error'}>
          {t.placement[u.status]}
        </StatusPill>
      </td>

      <td className="py-3.5 px-4 text-muted-foreground text-[11px]">
        {new Date(u.updated_at).toLocaleDateString()}
      </td>

      <td className="py-3.5 px-4 text-right">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer">
              <MoreVertical className="w-4 h-4" />
            </button>
          </DropdownMenu.Trigger>

          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              className="z-50 min-w-[160px] p-1 rounded-xl border border-border bg-card shadow-xl text-xs flex flex-col gap-0.5 animate-in fade-in-0 zoom-in-95"
            >
              <DropdownMenu.Item
                onClick={() => onSelectDetail(u)}
                className="flex items-center gap-2 px-3 py-2 rounded-lg text-foreground hover:bg-muted cursor-pointer outline-none"
              >
                <Eye className="w-3.5 h-3.5 text-primary" />
                <span>View Detail</span>
              </DropdownMenu.Item>

              <DropdownMenu.Item
                onClick={() => onResetPassword(u)}
                className="flex items-center gap-2 px-3 py-2 rounded-lg text-foreground hover:bg-muted cursor-pointer outline-none"
              >
                <KeyRound className="w-3.5 h-3.5 text-amber-500" />
                <span>Reset Password</span>
              </DropdownMenu.Item>

              {u.status === 'active' ? (
                <DropdownMenu.Item
                  onClick={() => onSuspend(u)}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer outline-none font-semibold"
                >
                  <UserX className="w-3.5 h-3.5" />
                  <span>Suspend Account</span>
                </DropdownMenu.Item>
              ) : (
                <DropdownMenu.Item
                  onClick={() => onReactivate(u)}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer outline-none font-semibold"
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>Reactivate Account</span>
                </DropdownMenu.Item>
              )}

              <DropdownMenu.Separator className="h-px bg-border my-1" />

              <DropdownMenu.Item
                onClick={() => onForceLogout(u)}
                className="flex items-center gap-2 px-3 py-2 rounded-lg text-muted-foreground hover:bg-muted cursor-pointer outline-none"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Force Logout</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </td>
    </tr>
  );
}, (prev, next) => {
  return (
    prev.u.id === next.u.id &&
    prev.u.status === next.u.status &&
    prev.u.full_name === next.u.full_name &&
    prev.u.email === next.u.email &&
    prev.u.course_count === next.u.course_count &&
    prev.u.must_change_password === next.u.must_change_password &&
    prev.u.updated_at === next.u.updated_at &&
    prev.activeRoleTab === next.activeRoleTab
  );
});

UserTableRow.displayName = 'UserTableRow';

export const UserManagementView: React.FC<{ onPlaceStudents?: PlaceStudents }> = ({ onPlaceStudents }) => {
  const {
    activeRoleTab,
    setActiveRoleTab,
    searchQuery,
    setSearchQuery,
    statusFilter,
    setStatusFilter,
    users,
    isLoading,
    loadError,
    fetchUsers,
    handleReactivate,
    handleForceLogout,
  } = useUserManagement();
  const { t } = useI18n();

  const handleRoleTabChange = (role: UserRoleType) => {
    startViewTransition(() => {
      setActiveRoleTab(role);
    });
  };

  // Modal & Drawer control state
  const [selectedUser, setSelectedUser] = useState<AdminUserRead | null>(null);
  const [isDetailDrawerOpen, setIsDetailDrawerOpen] = useState<boolean>(false);
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState<boolean>(false);
  const [isSuspendModalOpen, setIsSuspendModalOpen] = useState<boolean>(false);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState<boolean>(false);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState<boolean>(false);

  const handleResetPassword = (targetUser: AdminUserRead) => {
    setSelectedUser(targetUser);
    setIsPasswordModalOpen(true);
  };

  const handleSuspend = (targetUser: AdminUserRead) => {
    setSelectedUser(targetUser);
    setIsSuspendModalOpen(true);
  };


  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto animate-in fade-in duration-200">
      {/* Header Banner */}
      <div
        style={{ viewTransitionName: 'admin-header-banner' }}
        className="flex flex-col md:flex-row md:items-center justify-between gap-4"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-2xl font-bold font-heading text-foreground flex items-center gap-2">
            <Users className="w-6 h-6 text-primary" />
            User & Account Management
          </h2>
          <p className="text-xs text-muted-foreground">
            Manage student and educator profiles, reset credentials, configure account suspensions, and inspect offline work flags.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 md:shrink-0 self-start md:self-center">
          <button
            onClick={() => setIsCreateModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary hover:bg-accent-hover text-primary-foreground text-xs font-semibold transition-colors cursor-pointer shadow-xs"
          >
            <UserPlus className="w-4 h-4" />
            <span>Add Account</span>
          </button>

          <button
            onClick={() => setIsBulkModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card border border-border text-xs font-semibold hover:bg-muted text-foreground transition-colors cursor-pointer shadow-xs"
          >
            <FileSpreadsheet className="w-4 h-4 text-primary" />
            <span>Bulk Import CSV</span>
          </button>

          <button
            onClick={() => {
              startViewTransition(() => {
                fetchUsers();
              });
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card border border-border text-xs font-semibold hover:bg-muted text-foreground transition-colors cursor-pointer shadow-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-primary ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh Directory</span>
          </button>
        </div>
      </div>

      {/* Role Toggle Tabs */}
      <div
        style={{ viewTransitionName: 'admin-role-tabs' }}
        className="flex items-center gap-2 border-b border-border pb-3"
      >
        <button
          onClick={() => handleRoleTabChange('student')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
            activeRoleTab === 'student'
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <GraduationCap className="w-4 h-4" />
          <span>Students Directory</span>
        </button>

        <button
          onClick={() => handleRoleTabChange('educator')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
            activeRoleTab === 'educator'
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <BookOpen className="w-4 h-4" />
          <span>Educators Directory</span>
        </button>
      </div>

      {/* Search & Filter Toolbar */}
      <div className="p-4 rounded-2xl bg-card border border-border shadow-xs flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder={`Search ${activeRoleTab}s by name or email address...`}
            className="w-full h-10 pl-10 pr-4 rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
          />
        </div>

        <div className="flex items-center gap-3 w-full sm:w-auto">
          <div className="flex items-center gap-2 shrink-0">
            <Filter className="w-4 h-4 text-muted-foreground" />
            <span className="text-xs font-medium text-muted-foreground">Status:</span>
          </div>
          <select
            value={statusFilter}
            onChange={e => {
              const val = e.target.value;
              startViewTransition(() => {
                setStatusFilter(val);
              });
            }}
            className="h-10 px-3 rounded-xl border border-border bg-background text-xs font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all cursor-pointer"
          >
            <option value="all">All Account Statuses</option>
            <option value="active">Active Only</option>
            <option value="suspended">Suspended Only</option>
          </select>
        </div>
      </div>

      {/* Main User Directory Table */}
      <div
        style={{ viewTransitionName: 'admin-user-table' }}
        className="rounded-2xl border border-border bg-card shadow-xs overflow-hidden"
      >
        {isLoading ? (
          <div className="p-8 flex flex-col gap-4">
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : loadError ? (
          <div className="p-6">
            <LoadErrorBanner message={t.admin.usersFailed} onRetry={fetchUsers} />
          </div>
        ) : users.length === 0 ? (
          <div className="p-12 text-center flex flex-col items-center justify-center gap-2">
            <Users className="w-10 h-10 text-muted-foreground opacity-40" />
            <span className="text-sm font-semibold text-foreground">No accounts found</span>
            <span className="text-xs text-muted-foreground">
              No {activeRoleTab} records matched your search or status filter criteria.
            </span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <th className="py-3.5 px-4">{t.placementReport.name}</th>
                  <th className="py-3.5 px-4">{t.placementReport.email}</th>
                  <th className="py-3.5 px-4">
                    <CourseCountLabel role={activeRoleTab} mode={users[0]?.cohort_mode} />
                  </th>
                  <th className="py-3.5 px-4">{t.placementReport.status}</th>
                  <th className="py-3.5 px-4">{t.placementReport.updated}</th>
                  <th className="py-3.5 px-4 text-right">{t.placementReport.menu}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {users.map(u => (
                  <UserTableRow
                    key={u.id}
                    u={u}
                    activeRoleTab={activeRoleTab}
                    onSelectDetail={item => {
                      setSelectedUser(item);
                      setIsDetailDrawerOpen(true);
                    }}
                    onResetPassword={handleResetPassword}
                    onSuspend={handleSuspend}
                    onReactivate={handleReactivate}
                    onForceLogout={handleForceLogout}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Password Reset Modal */}
      <PasswordResetModal
        isOpen={isPasswordModalOpen}
        onClose={() => setIsPasswordModalOpen(false)}
        user={selectedUser}
        onSuccess={fetchUsers}
      />

      {/* Suspend Confirmation Modal */}
      <SuspendConfirmModal
        isOpen={isSuspendModalOpen}
        onClose={() => setIsSuspendModalOpen(false)}
        user={selectedUser}
        onSuccess={fetchUsers}
      />

      {/* User Detail Slide-over Drawer */}
      <UserDetailDrawer
        isOpen={isDetailDrawerOpen}
        onClose={() => setIsDetailDrawerOpen(false)}
        userId={selectedUser?.id || null}
        onTriggerReset={() => {
          if (selectedUser) {
            setIsDetailDrawerOpen(false);
            handleResetPassword(selectedUser);
          }
        }}
        onTriggerSuspend={() => {
          if (selectedUser) {
            setIsDetailDrawerOpen(false);
            handleSuspend(selectedUser);
          }
        }}
        onTriggerReactivate={() => {
          if (selectedUser) {
            setIsDetailDrawerOpen(false);
            handleReactivate(selectedUser);
          }
        }}
        onTriggerForceLogout={() => {
          if (selectedUser) {
            handleForceLogout(selectedUser);
          }
        }}
      />

      {/* Create Account Modal */}
      <CreateUserModal
        onPlaceStudents={onPlaceStudents}
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onSuccess={fetchUsers}
      />

      {/* Bulk Account Import Modal */}
      <BulkUserImportModal
        onPlaceStudents={onPlaceStudents}
        isOpen={isBulkModalOpen}
        onClose={() => setIsBulkModalOpen(false)}
        onSuccess={fetchUsers}
      />
    </div>
  );
};
