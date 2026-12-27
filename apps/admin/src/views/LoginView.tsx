import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../../../../packages/registry/items/card/react/card.js';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Field, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import { Alert } from '../components/alert.js';

export interface LoginViewProps {
  error: string;
  busy: boolean;
  onSubmit: (login: string, password: string) => void;
}

/** Standalone login form for cookie-session modes (users|both, task:5852). */
export function LoginView({ error, busy, onSubmit }: LoginViewProps) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const canSubmit = !busy && login.trim().length > 0 && password.length > 0;

  return (
    <main id="login" className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground antialiased">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Sign in</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSubmit) onSubmit(login.trim(), password);
            }}
          >
            <Field name="login">
              <FieldLabel htmlFor="login-input">Login</FieldLabel>
              <Input
                id="login-input"
                name="login"
                autoComplete="username"
                value={login}
                onValueChange={(value: string) => setLogin(value)}
              />
            </Field>
            <Field name="password">
              <FieldLabel htmlFor="password-input">Password</FieldLabel>
              <Input
                id="password-input"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onValueChange={(value: string) => setPassword(value)}
              />
            </Field>
            {error ? (
              <Alert data-testid="login-error">
              {error}
            </Alert>
            ) : null}
            <Button type="submit" variant="primary" size="md" disabled={!canSubmit}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
