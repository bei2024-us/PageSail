import { AboutDialog, DuplicateDocumentDialog } from './components/overlays/AboutAndDuplicateDialogs';
import { CaptureModal } from './components/overlays/CaptureModal';
import { ExternalShareSheet, QuickLookupSheet } from './components/overlays/ExternalShareSheet';
import { TerminologyManagerModal } from './components/overlays/TerminologyManagerModal';
import { UnifiedSearchModal } from './components/overlays/UnifiedSearchModal';
import { AppShell } from './components/shell/AppShell';
import { VisualReviewStudio } from './components/shell/VisualReviewStudio';
import { PrototypeProvider, usePrototypeStore } from './store/usePrototypeStore';
import { ExploreView } from './views/ExploreView';
import { HomeLibraryView } from './views/HomeLibraryView';
import { PlayerView } from './views/PlayerView';
import { ReaderView } from './views/ReaderView';
import { ResourcesView } from './views/ResourcesView';
import { SettingsView } from './views/SettingsView';
import { TempWorkbenchView } from './views/TempWorkbenchView';

function PrototypeRouter() {
  const { route } = usePrototypeStore();

  return (
    <AppShell>
      {route === 'home' && <HomeLibraryView />}
      {route === 'reader' && <ReaderView />}
      {route === 'temp' && <TempWorkbenchView />}
      {route === 'explore' && <ExploreView />}
      {route === 'player' && <PlayerView />}
      {route === 'resources' && <ResourcesView />}
      {route === 'settings' && <SettingsView />}

      <UnifiedSearchModal />
      <TerminologyManagerModal />
      <CaptureModal />
      <ExternalShareSheet />
      <QuickLookupSheet />
      <DuplicateDocumentDialog />
      <AboutDialog />
      <VisualReviewStudio />
    </AppShell>
  );
}

export default function App() {
  return (
    <PrototypeProvider>
      <PrototypeRouter />
    </PrototypeProvider>
  );
}
