import type { User } from '@chitchat/shared';
import { useEffect, useState } from 'react';
import { errorMessage, me } from './api';
import { AuthScreen } from './components/AuthScreen';
import { ChatShell } from './components/ChatShell';
import { CheckingScreen } from './components/CheckingScreen';

type Session =
  | { status: 'checking' }
  | { status: 'signedOut'; notice?: string }
  | { status: 'signedIn'; user: User };

export function App() {
  const [session, setSession] = useState<Session>({ status: 'checking' });

  useEffect(() => {
    let cancelled = false;
    me()
      .then((user) => {
        if (cancelled) return;
        setSession(
          user ? { status: 'signedIn', user } : { status: 'signedOut' },
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSession({ status: 'signedOut', notice: errorMessage(err) });
      });
    // Ignores a reply that lands after unmount, which React's StrictMode
    // triggers on purpose in development by mounting twice.
    return () => {
      cancelled = true;
    };
  }, []);

  if (session.status === 'checking') return <CheckingScreen />;

  if (session.status === 'signedOut') {
    return (
      <AuthScreen
        notice={session.notice}
        onSignedIn={(user) => setSession({ status: 'signedIn', user })}
      />
    );
  }

  return (
    <ChatShell
      user={session.user}
      onSignedOut={() => setSession({ status: 'signedOut' })}
    />
  );
}
