import { lazy, Suspense, useEffect, useMemo } from 'react';
import { AppStatus } from '../AppStatus';
import { LoginScreen } from './LoginScreen';
import { createSession } from './session';
import { SessionContext, useSession } from './sessionContext';
import { createStore, GameContext, useGame } from './store';
import { Toasts } from './Toasts';

const GameScreen = lazy(async () => ({ default: (await import('./GameScreen')).GameScreen }));

function Gate() {
  const status = useGame((s) => s.status);
  const city = useGame((s) =>
    s.view ? `${String(s.view.season.startMs)}.${s.view.playerId}` : undefined,
  );
  const session = useSession();
  if (status === 'loading') return <AppStatus>Checking your session…</AppStatus>;
  return status === 'anon' ? (
    <LoginScreen onLogin={(c) => session.login(c)} onRegister={(c) => session.register(c)} />
  ) : (
    <Suspense fallback={<AppStatus>Opening your city…</AppStatus>}>
      <GameScreen key={city} />
    </Suspense>
  );
}

/** Owns the store and the session; shows the sign-in screen or the game. */
export function GameApp() {
  const store = useMemo(() => createStore(), []);
  const session = useMemo(() => createSession(store), [store]);
  useEffect(() => {
    void session.start();
    return () => {
      session.stop();
    };
  }, [session]);
  return (
    <GameContext.Provider value={store}>
      <SessionContext.Provider value={session}>
        <Gate />
        <Toasts />
      </SessionContext.Provider>
    </GameContext.Provider>
  );
}
