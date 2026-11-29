import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  USERNAME_PATTERN,
  type User,
} from '@chitchat/shared';
import {
  Alert,
  Anchor,
  Button,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useState, type FormEvent } from 'react';
import { errorMessage, login, register } from '../api';

type Mode = 'login' | 'register';
type FieldErrors = { username?: string; password?: string };

const COPY = {
  login: {
    title: 'Log in',
    submit: 'Log in',
    switchPrompt: 'New here?',
    switchAction: 'Create an account',
  },
  register: {
    title: 'Create account',
    submit: 'Create account',
    switchPrompt: 'Already have an account?',
    switchAction: 'Log in',
  },
};

const USERNAME_RULE = 'Use 3 to 20 lowercase letters, digits or underscores.';

function validate(mode: Mode, username: string, password: string) {
  const errors: FieldErrors = {};
  if (!username) {
    errors.username = 'Enter your username.';
  } else if (mode === 'register' && !USERNAME_PATTERN.test(username)) {
    errors.username = USERNAME_RULE;
  }
  if (!password) {
    errors.password = 'Enter your password.';
  } else if (password.length > MAX_PASSWORD_LENGTH) {
    errors.password = `Too long. Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  } else if (mode === 'register' && password.length < MIN_PASSWORD_LENGTH) {
    errors.password = `Too short. Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return errors;
}

type Props = { onSignedIn: (user: User) => void };

export function AuthForm({ onSignedIn }: Props) {
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const copy = COPY[mode];

  function switchMode() {
    setMode(mode === 'login' ? 'register' : 'login');
    setFieldErrors({});
    setServerError(undefined);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;

    const cleanUsername = username.trim().toLowerCase();
    const errors = validate(mode, cleanUsername, password);
    setFieldErrors(errors);
    setServerError(undefined);
    if (errors.username || errors.password) return;

    setBusy(true);
    try {
      const send = mode === 'login' ? login : register;
      onSignedIn(await send({ username: cleanUsername, password }));
    } catch (err) {
      setServerError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <Stack>
        <Title order={2} size="h3">
          {copy.title}
        </Title>

        <TextInput
          label="Username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={username}
          onChange={(event) => setUsername(event.currentTarget.value)}
          error={fieldErrors.username}
        />

        <PasswordInput
          label="Password"
          name="password"
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
          error={fieldErrors.password}
        />

        {serverError && <Alert color="red">{serverError}</Alert>}

        <Button type="submit" loading={busy} disabled={busy} fullWidth>
          {copy.submit}
        </Button>

        <Text size="sm" ta="center">
          {copy.switchPrompt}{' '}
          <Anchor
            component="button"
            type="button"
            size="sm"
            onClick={switchMode}
          >
            {copy.switchAction}
          </Anchor>
        </Text>
      </Stack>
    </form>
  );
}
