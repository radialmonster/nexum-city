import { lazy, Suspense } from 'react';
import { AppStatus, ScreenBoundary } from './AppStatus';
import { GameApp } from './game/GameApp';
import { ThemeProvider } from './theme/ThemeProvider';

const HallOfFame = lazy(async () => ({ default: (await import('./game/HallOfFame')).HallOfFame }));
const KitPage = lazy(async () => ({ default: (await import('./KitPage')).KitPage }));
const MapScreen = lazy(async () => ({ default: (await import('./map/MapScreen')).MapScreen }));

/** Simple path matching, no router dependency. `/` is the game, `/hall` is the hall of fame, `/map` is the demo map, `/kit` is the UI kit. */
export function App({ path = window.location.pathname }: { path?: string }) {
  return (
    <ThemeProvider>
      <ScreenBoundary key={path}>
        <Suspense fallback={<AppStatus>Loading screen…</AppStatus>}>
          {path === '/kit' || path === '/kit/' ? (
            <KitPage />
          ) : path === '/map' || path === '/map/' ? (
            <MapScreen />
          ) : path === '/hall' || path === '/hall/' ? (
            <HallOfFame />
          ) : path === '/' ? (
            <GameApp />
          ) : (
            <NotFound />
          )}
        </Suspense>
      </ScreenBoundary>
    </ThemeProvider>
  );
}

function NotFound() {
  return <p>Not found.</p>;
}
