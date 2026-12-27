import { useContext, useEffect, useState } from 'react';
import { Badge } from '../../../../packages/registry/items/badge/react/badge.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Field, FieldDescription, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import { SegmentedControl, SegmentedControlItem } from '../../../../packages/registry/items/segmented-control/react/segmented-control.js';
import { DataTable, type DataTableColumn } from '../../../../packages/registry/items/data-table/react/data-table.js';
import { formatStamp } from '../format.js';
import type { SubjectRole, UserRow } from '../adapter.js';
import { Alert } from '../components/alert.js';
import { DetailScreen, EntityLink, Facts, ListScreen, NavContext, PagedTable } from '../components/screen.js';
import { CreateDialog, DialogActions } from '../components/dialog.js';

export const LOGIN_PATTERN = /^[a-z0-9._-]{3,64}$/;
export const MIN_PASSWORD_LENGTH = 12;
const ROLES: SubjectRole[] = ['admin', 'operator', 'viewer'];

function isRole(value: string | null): value is SubjectRole {
  return value === 'admin' || value === 'operator' || value === 'viewer';
}

export interface UsersViewProps {
  users: UserRow[];
  loading: boolean;
  error: string;
  note: string;
  busy: boolean;
  onSetDisabled: (id: string, disabled: boolean) => void;
  onRevokeSessions: (id: string) => void;
}

type UserTableRow = UserRow & Record<string, unknown>;

/** Admin-only Users screen (task:5853, decision:119) — list = DataTable, actions on the entity page. */
export function UsersView(props: UsersViewProps) {
  const { users, loading, error, note, busy } = props;
  const nav = useContext(NavContext);

  const columns: DataTableColumn<UserTableRow>[] = [
    {
      id: 'login',
      header: 'Login',
      cell: (row) => <EntityLink route="access/users" id={row.id}>{row.login}</EntityLink>,
    },
    {
      id: 'role',
      header: 'Role',
      cell: (row) => <span className="text-sm text-muted-foreground">{row.role}</span>,
    },
    {
      id: 'state',
      header: 'State',
      cell: (row) => (
        <Badge variant={row.disabledAt ? 'secondary' : 'success'}>{row.disabledAt ? 'disabled' : 'active'}</Badge>
      ),
    },
    {
      id: 'createdAt',
      header: 'Created',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.createdAt)}</span>,
    },
    {
      id: 'lastLoginAt',
      header: 'Last login',
      cell: (row) => <span className="text-sm text-muted-foreground">{formatStamp(row.lastLoginAt)}</span>,
    },
    {
      id: 'actions',
      header: '',
      cell: (row) => (
        <span className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={busy}
            aria-label={`Revoke sessions of ${row.login}`}
            onClick={() => props.onRevokeSessions(row.id)}
          >
            Revoke sessions
          </Button>
          <Button
            type="button"
            variant={row.disabledAt ? 'default' : 'destructive'}
            size="sm"
            disabled={busy}
            aria-label={`${row.disabledAt ? 'Enable' : 'Disable'} ${row.login}`}
            onClick={() => props.onSetDisabled(row.id, row.disabledAt === null || row.disabledAt === undefined)}
          >
            {row.disabledAt ? 'Enable' : 'Disable'}
          </Button>
        </span>
      ),
    },
  ];

  return (
    <ListScreen
      id="users"
      title="Users"
      actions={
        <Button type="button" variant="primary" size="md" onClick={() => nav.go('access/users/new')}>
          New user
        </Button>
      }
      note={note ? <Alert data-testid="users-note">{note}</Alert> : null}
    >
      <PagedTable
        columns={columns}
        rows={users.map((u) => ({ ...u }) as UserTableRow)}
        loading={loading}
        error={error}
        emptyLabel="No users."
        getRowId={(row) => row.id}
      />
    </ListScreen>
  );
}

export interface UserDetailViewProps {
  userId: string;
  users: UserRow[];
  loading: boolean;
  note: string;
  busy: boolean;
  onSetRole: (id: string, role: SubjectRole) => void;
  onSetDisabled: (id: string, disabled: boolean) => void;
  onSetPassword: (id: string, password: string) => void;
  onRevokeSessions: (id: string) => void;
}

/** /access/users/:id — role change, password reset, sessions, disable. */
export function UserDetailView(props: UserDetailViewProps) {
  const { userId, users, note, busy } = props;
  const user = users.find((u) => u.id === userId) ?? null;
  const [resetPassword, setResetPassword] = useState('');
  const [resetError, setResetError] = useState('');
  const [pendingReset, setPendingReset] = useState(false);

  useEffect(() => {
    if (!pendingReset || busy) return;
    setPendingReset(false);
    if (note === '' && !resetError) setResetPassword('');
  }, [busy, pendingReset, note, resetError]);

  // switching to another user drops the previous user's password draft and error
  useEffect(() => {
    setResetPassword('');
    setResetError('');
    setPendingReset(false);
  }, [userId]);

  if (!user) {
    return (
      <DetailScreen id="users-detail" backTarget="access/users" backLabel="Users" title={userId}>
        <Alert>{props.loading ? 'Loading…' : 'User not found.'}</Alert>
      </DetailScreen>
    );
  }

  const userIdValue = user.id;
  function submitReset() {
    if (resetPassword.length < MIN_PASSWORD_LENGTH) {
      setResetError(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
      return;
    }
    setResetError('');
    setPendingReset(true);
    props.onSetPassword(userIdValue, resetPassword);
  }

  return (
    <DetailScreen
      id="users-detail"
      backTarget="access/users"
      backLabel="Users"
      title={user.login}
      badges={
        <>
          <span className="text-sm text-muted-foreground">{user.role}</span>
          <Badge variant={user.disabledAt ? 'secondary' : 'success'}>{user.disabledAt ? 'disabled' : 'active'}</Badge>
        </>
      }
      actions={
        <span className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={busy}
            aria-label={`Revoke sessions of ${user.login}`}
            onClick={() => props.onRevokeSessions(user.id)}
          >
            Revoke sessions
          </Button>
          <Button
            type="button"
            variant={user.disabledAt ? 'default' : 'destructive'}
            size="sm"
            disabled={busy}
            aria-label={`${user.disabledAt ? 'Enable' : 'Disable'} ${user.login}`}
            onClick={() => props.onSetDisabled(user.id, user.disabledAt === null || user.disabledAt === undefined)}
          >
            {user.disabledAt ? 'Enable' : 'Disable'}
          </Button>
        </span>
      }
      note={note ? <Alert data-testid="users-note">{note}</Alert> : null}
    >
      <Facts
        items={[
          { label: 'Id', value: user.id },
          { label: 'Created', value: formatStamp(user.createdAt) },
          { label: 'Last login', value: formatStamp(user.lastLoginAt) },
        ]}
      />

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-muted-foreground">Role</span>
        <SegmentedControl
          name={`role-${user.login}`}
          value={user.role}
          disabled={busy}
          onValueChange={(value: string | null) => {
            if (isRole(value) && value !== user.role) {
              setResetError('');
              props.onSetRole(user.id, value);
            }
          }}
        >
          {ROLES.map((role) => (
            <SegmentedControlItem key={role} value={role}>
              {role}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) submitReset();
        }}
      >
        <Field name={`reset-password-${user.id}`} className="min-w-52 flex-1">
          <FieldLabel htmlFor={`reset-password-${user.id}`}>New password</FieldLabel>
          <Input
            id={`reset-password-${user.id}`}
            type="password"
            autoComplete="new-password"
            placeholder="at least 12 characters"
            value={resetPassword}
            onValueChange={(value: string) => setResetPassword(value)}
          />
        </Field>
        <Button type="submit" variant="primary" size="md" disabled={busy}>
          Save password
        </Button>
      </form>
      {resetError ? <Alert data-testid="users-reset-error">{resetError}</Alert> : null}
    </DetailScreen>
  );
}

export interface UserNewViewProps {
  note: string;
  busy: boolean;
  onCreate: (input: { login: string; password: string; role: SubjectRole }) => void;
}

/** /access/users/new — create form of a local account. */
export function UserNewView(props: UserNewViewProps) {
  const { note, busy } = props;
  const nav = useContext(NavContext);
  const [newLogin, setNewLogin] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<SubjectRole>('operator');
  const [formError, setFormError] = useState('');
  const [pendingCreate, setPendingCreate] = useState(false);

  // Clear password fields only after the request succeeds — a rejected create
  // (e.g. login-exists) must not make the admin retype a 12+ char password.
  useEffect(() => {
    if (!pendingCreate || busy) return;
    setPendingCreate(false);
    if (note === '' && !formError) {
      setNewPassword('');
      nav.go('access/users');
    }
  }, [busy, pendingCreate, note, formError, nav]);

  function submitCreate() {
    const login = newLogin.trim();
    if (!LOGIN_PATTERN.test(login)) {
      setFormError('login must be 3–64 chars: a-z, 0-9, dot, dash, underscore');
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setFormError(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
      return;
    }
    setFormError('');
    setPendingCreate(true);
    props.onCreate({ login, password: newPassword, role: newRole });
  }

  return (
    <CreateDialog
      id="users-new"
      title="Create user"
      description="A local account signs in with a cookie session; the role decides what the sidebar shows."
      note={note ? <Alert data-testid="users-note">{note}</Alert> : null}
      onClose={() => nav.go('access/users')}
    >
      <form
        id="users-create"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) submitCreate();
        }}
      >
        <Field name="new-login">
          <FieldLabel htmlFor="new-user-login">Login</FieldLabel>
          <Input
            id="new-user-login"
            name="login"
            autoComplete="off"
            placeholder="alice"
            value={newLogin}
            onValueChange={(value: string) => setNewLogin(value)}
          />
          <FieldDescription>3–64 chars: a-z, 0-9, dot, dash, underscore.</FieldDescription>
        </Field>
        <Field name="new-password">
          <FieldLabel htmlFor="new-user-password">Password</FieldLabel>
          <Input
            id="new-user-password"
            name="password"
            type="password"
            autoComplete="new-password"
            placeholder="at least 12 characters"
            value={newPassword}
            onValueChange={(value: string) => setNewPassword(value)}
          />
          <FieldDescription>At least 12 characters.</FieldDescription>
        </Field>
        <Field name="new-role">
          <FieldLabel>Role</FieldLabel>
          <SegmentedControl
            name="new-user-role"
            value={newRole}
            onValueChange={(value: string | null) => {
              if (isRole(value)) setNewRole(value);
            }}
          >
            {ROLES.map((role) => (
              <SegmentedControlItem key={role} value={role}>
                {role}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </Field>
        {formError ? <Alert data-testid="users-create-error">{formError}</Alert> : null}
        <DialogActions>
          <Button type="button" variant="default" size="md" onClick={() => nav.go('access/users')}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={busy}>
            Create user
          </Button>
        </DialogActions>
      </form>
    </CreateDialog>
  );
}
