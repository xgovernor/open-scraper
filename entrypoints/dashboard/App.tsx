import React, { useState } from 'react';
import { DataGridSheet } from './components/DataGridSheet';
import { HeroSection } from './components/HeroSection';
import { useScraperEngine } from './hooks/useScraperEngine';

export const App: React.FC = () => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const engine = useScraperEngine();

  return (
    <div id="app" className="app-shell">
      <HeroSection
        activeTab={engine.activeTab}
        connectionStatus={engine.connectionStatus}
        connectionLabel={engine.connectionLabel}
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
        settings={engine.settings}
        advancedOpen={advancedOpen}
        onToggleAdvanced={() => setAdvancedOpen((prev) => !prev)}
        onUpdateSettings={engine.updateSettings}
        onStartOrResume={() => void engine.startOrResumeRun()}
        onPause={engine.pauseRun}
        onStop={engine.stopRun}
        onTryAnotherTable={() => void engine.tryAnotherTable()}
        onStartPicker={() => void engine.startPicker()}
        onPickNext={() => void engine.pickNextButton()}
        onUpdateField={engine.updateField}
        onRemoveField={engine.removeField}
        onSaveDraft={() => void engine.saveDraft()}
      />

      <DataGridSheet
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
        onAddField={engine.addField}
        onResetColumns={engine.resetColumns}
        onRenameField={engine.renameField}
        onRemoveField={engine.removeField}
        onExportCsv={() => void engine.exportCsv()}
        onExportXlsx={() => void engine.exportXlsx()}
        onExportJsonl={() => void engine.exportJsonl()}
        onCopyAll={() => void engine.copyAll()}
      />
    </div>
  );
};
