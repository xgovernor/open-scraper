import React, { useState } from 'react';
import { DataGridSheet } from './components/DataGridSheet';
import { HeroSection } from './components/HeroSection';
import { Navbar } from './components/Navbar';
import { SettingsDrawer } from './components/SettingsDrawer';
import { useScraperEngine } from './hooks/useScraperEngine';

export const App: React.FC = () => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const engine = useScraperEngine();
  const hasPreviewData = Boolean(engine.currentPreview && engine.draftFields.length > 0);

  return (
    <div id="app" className="app-shell">
      <div className="top-stage">
        <Navbar
          activeTab={engine.activeTab}
          connectionStatus={engine.connectionStatus}
          connectionLabel={engine.connectionLabel}
          theme={engine.extensionSettings.theme ?? 'light'}
          settingsOpen={settingsOpen}
          onToggleSettings={() => {
            void engine.refreshStorageSummary();
            void engine.refreshIncognitoAccess();
            setSettingsOpen((prev) => !prev);
          }}
          onToggleTheme={engine.toggleTheme}
        />

        <HeroSection
          activeTab={engine.activeTab}
          currentPreview={engine.currentPreview}
          detectedCount={engine.detectedCandidates.length}
          candidateIndex={engine.candidateIndex}
          activeSession={engine.activeSession}
          draftFields={engine.draftFields}
          isRunning={engine.isRunning}
          isPaused={engine.isPaused}
          elapsedSeconds={engine.elapsedSeconds}
          runMessage={engine.runMessage}
          draftStatus={engine.draftStatus}
          recovery={engine.recovery}
          settings={engine.settings}
          advancedOpen={advancedOpen}
          onToggleAdvanced={() => setAdvancedOpen((prev) => !prev)}
          onUpdateSettings={engine.updateSettings}
          onStartOrResume={() => void engine.startOrResumeRun()}
          onPause={engine.pauseRun}
          onStop={engine.stopRun}
          onTryAnotherTable={() => void engine.tryAnotherTable()}
          onStartPicker={() => void engine.startPicker()}
          onUpdateField={engine.updateField}
          onRemoveField={engine.removeField}
          onSaveDraft={() => void engine.saveDraft()}
          onReopenAndResume={() => void engine.reopenAndResume()}
          onResumeOnCurrentTab={() => void engine.resumeOnCurrentTab()}
        />
      </div>

      {hasPreviewData && (
        <DataGridSheet
          themeMode={engine.extensionSettings.theme ?? 'light'}
          hasActiveTab={Boolean(engine.activeTab)}
          currentPreview={engine.currentPreview}
          draftFields={engine.draftFields}
          columnsRevision={engine.columnsRevision}
          rows={engine.displayRows}
          totalCount={engine.totalCount}
          showingCollected={engine.showingCollected}
          isRunning={engine.isRunning}
          detectedCount={engine.detectedCandidates.length}
          candidateIndex={engine.candidateIndex}
          onRefreshPreview={() => void engine.refreshPreview()}
          onStartPicker={() => void engine.startPicker()}
          onPickNext={() => void engine.pickNextButton()}
          onAddField={engine.addField}
          onResetColumns={engine.resetColumns}
          onRenameField={engine.renameField}
          onRemoveField={engine.removeField}
          onExportCsv={() => void engine.exportCsv()}
          onExportXlsx={() => void engine.exportXlsx()}
          onExportJsonl={() => void engine.exportJsonl()}
          onCopyAll={() => void engine.copyAll()}
        />
      )}

      <SettingsDrawer
        open={settingsOpen}
        settings={engine.extensionSettings}
        incognitoAllowed={engine.incognitoAllowed}
        storageSummary={engine.storageSummary}
        isRunning={engine.isRunning}
        onClose={() => setSettingsOpen(false)}
        onUpdate={engine.updateExtensionSettings}
        onReset={engine.resetExtensionSettings}
        onClearHistory={engine.clearHistory}
        onOpenExtensionSettings={() => void engine.openExtensionSettings()}
      />
    </div>
  );
};
