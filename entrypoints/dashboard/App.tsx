import React, { useState } from 'react';
import { AdvancedRunDrawer } from './components/AdvancedRunDrawer';
import { DataGridSheet } from './components/DataGridSheet';
import { HeroSection } from './components/HeroSection';
import { Navbar } from './components/Navbar';
import { SettingsDrawer } from './components/SettingsDrawer';
import { useScraperEngine } from './hooks/useScraperEngine';

export const App: React.FC = () => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const engine = useScraperEngine();
  const hasSheetData = Boolean(
    (engine.currentPreview && engine.draftFields.length > 0) || engine.viewingSavedSession
  );

  return (
    <div id="app" className="app-shell">
      <div className="top-stage">
        <Navbar
          activeTab={engine.activeTab}
          connectionStatus={engine.connectionStatus}
          connectionLabel={engine.connectionLabel}
          theme={engine.extensionSettings.theme ?? 'light'}
          settingsOpen={settingsOpen}
          savedSessions={engine.savedSessions}
          activeRunningSessionId={engine.isRunning ? engine.activeSession?.id ?? null : null}
          viewingSavedSessionId={engine.viewingSavedSessionId}
          recipes={engine.recipes}
          matchingRecipeIds={engine.matchingRecipes.map((m) => m.recipe.id)}
          canSaveRecipe={Boolean(engine.currentPreview && engine.listDraftFields.length > 0 && !engine.viewingSavedSession)}
          onRefreshRecipes={engine.refreshRecipes}
          onSaveRecipe={engine.saveCurrentAsRecipe}
          onApplyRecipe={engine.applyRecipe}
          onDeleteRecipe={engine.deleteRecipe}
          onExportRecipes={engine.exportRecipesJson}
          onImportRecipes={engine.importRecipesJson}
          onRefreshSavedSessions={engine.refreshSavedSessions}
          onOpenSavedSession={engine.openSavedSession}
          onDownloadSavedSession={engine.downloadSavedSession}
          onDeleteSavedSession={engine.deleteSavedSession}
          onToggleSettings={() => {
            void engine.refreshStorageSummary();
            void engine.refreshIncognitoAccess();
            void engine.refreshGrantedOrigins();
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
          draftFields={engine.listDraftFields}
          isRunning={engine.isRunning}
          isPaused={engine.isPaused}
          elapsedSeconds={engine.elapsedSeconds}
          runMessage={engine.runMessage}
          recovery={engine.recovery}
          advancedOpen={advancedOpen}
          scrapeMode={engine.settings.scrapeMode}
          detailReady={engine.detailFields.length > 0 && Boolean(engine.settings.detailUrlFieldId)}
          isSamplingDetails={engine.isSamplingDetails}
          detailSamplingProgress={engine.detailSamplingProgress}
          onScrapeModeChange={(mode) => engine.updateSettings({ scrapeMode: mode })}
          onSampleDetails={() => void engine.sampleDetailFields()}
          onToggleAdvanced={() => setAdvancedOpen((prev) => !prev)}
          onStartOrResume={() => void engine.startOrResumeRun()}
          onPause={engine.pauseRun}
          onStop={engine.stopRun}
          onTryAnotherTable={() => void engine.tryAnotherTable()}
          onStartPicker={() => void engine.startPicker()}
          onReopenAndResume={() => void engine.reopenAndResume()}
          siteAccess={engine.siteAccess}
          onGrantSiteAccess={() => void engine.grantActiveSiteAccess()}
          ungrantedFrames={engine.ungrantedFrames}
          selectedFrameId={engine.selectedFrameId}
          onScanEmbeddedFrame={(frame) => void engine.scanEmbeddedFrame(frame)}
          onResetToMainFrame={() => void engine.resetToMainFrame()}
          savedDraft={engine.savedDraft}
          onRestoreSavedDraft={() => void engine.restoreSavedDraft()}
          onDismissSavedDraft={() => void engine.dismissSavedDraft()}
          apiCaptureEnabled={engine.apiCaptureEnabled}
          capturedApis={engine.capturedApis}
          onToggleApiCapture={() => void engine.toggleApiCapture()}
          onSelectCapturedApi={engine.selectCapturedApi}
          onClearCapturedApis={() => void engine.clearCapturedApis()}
        />
      </div>

      {hasSheetData && (
        <DataGridSheet
          themeMode={engine.extensionSettings.theme ?? 'light'}
          hasActiveTab={Boolean(engine.activeTab)}
          currentPreview={engine.currentPreview}
          draftFields={engine.draftFields}
          columnsRevision={engine.columnsRevision}
          rows={engine.displayRows}
          totalCount={engine.totalCount}
          showingCollected={engine.showingCollected}
          currentPage={engine.currentPage}
          pageSize={engine.pageSize}
          isLoadingPage={engine.isLoadingPage}
          onPageChange={(page) => void engine.goToPage(page)}
          onPageSizeChange={(size) => void engine.changePageSize(size)}
          isRunning={engine.isRunning}
          detectedCount={engine.detectedCandidates.length}
          candidateIndex={engine.candidateIndex}
          rowCleaning={engine.rowCleaning}
          viewingSavedSession={engine.viewingSavedSession}
          suggestedRecipe={engine.suggestedRecipe}
          onChangeRowCleaning={engine.updateRowCleaning}
          onResetRowCleaning={engine.resetRowCleaning}
          onCloseSavedSessionView={() => void engine.closeSavedSessionView()}
          onResumeSavedSession={(sess) => void engine.resumeSavedSession(sess)}
          onApplySuggestedRecipe={(recipe) => void engine.applyRecipe(recipe)}
          onDismissSuggestedRecipe={engine.dismissSuggestedRecipe}
          onRefreshPreview={() => void engine.refreshPreview()}
          onStartPicker={() => void engine.startPicker()}
          onPickListColumn={() => void engine.pickListColumn()}
          onPickNext={() => void engine.pickNextButton()}
          onAddField={engine.addField}
          onResetColumns={engine.resetColumns}
          onRenameField={engine.renameField}
          onUpdateField={engine.updateField}
          onToggleFieldHidden={engine.toggleFieldHidden}
          onShowAllFields={engine.showAllFields}
          onReorderField={engine.reorderField}
          onRemoveField={engine.removeField}
          onExportCsv={(opts) => void engine.exportCsv(opts)}
          onExportXlsx={(opts) => void engine.exportXlsx(opts)}
          onExportJsonl={(opts) => void engine.exportJsonl(opts)}
          onExportJson={(opts) => void engine.exportJson(opts)}
          onCopyAll={(opts) => void engine.copyAll(opts)}
          onCopyMarkdown={(opts) => void engine.copyMarkdown(opts)}
          onExportMediaZip={engine.exportMediaZip}
          onSendWebhook={engine.sendWebhook}
          onExportSelected={(selected) => engine.exportSelectedRows(selected)}
          onCopySelected={(selected) => void engine.copySelectedRows(selected)}
          onDeleteSelected={(indices) => engine.deleteSelectedRows(indices)}
          onUpdateFieldTransforms={engine.updateFieldTransforms}
          onSplitFieldIntoColumns={engine.splitFieldIntoColumns}
          builtInAiAvailability={engine.builtInAiAvailability}
          isBuiltInAiDownloading={engine.isBuiltInAiDownloading}
          builtInAiProgress={engine.builtInAiProgress}
          aiOutputLanguage={engine.extensionSettings.aiOutputLanguage ?? 'en'}
          onDownloadBuiltInAi={() => void engine.downloadBuiltInAi()}
          onEnrichColumnWithAi={engine.enrichColumnWithAi}
          apiCaptureEnabled={engine.apiCaptureEnabled}
          capturedApis={engine.capturedApis}
          onToggleApiCapture={() => void engine.toggleApiCapture()}
          onSelectCapturedApi={engine.selectCapturedApi}
          onClearCapturedApis={() => void engine.clearCapturedApis()}
        />
      )}

      <AdvancedRunDrawer
        open={advancedOpen}
        onClose={() => setAdvancedOpen(false)}
        settings={engine.settings}
        enableBuiltInAiFallback={Boolean(engine.extensionSettings.enableBuiltInAiFallback)}
        builtInAiAvailability={engine.builtInAiAvailability}
        isBuiltInAiDownloading={engine.isBuiltInAiDownloading}
        builtInAiProgress={engine.builtInAiProgress}
        onToggleBuiltInAiFallback={(enabled) => engine.updateExtensionSettings({ enableBuiltInAiFallback: enabled })}
        onDownloadBuiltInAi={() => void engine.downloadBuiltInAi()}
        currentPreview={engine.currentPreview}
        draftFields={engine.draftFields}
        detailFields={engine.detailFields}
        draftStatus={engine.draftStatus}
        activeSession={engine.activeSession}
        isRunning={engine.isRunning}
        isDiscoveringUrls={engine.isDiscoveringUrls}
        queueError={engine.queueError}
        onUpdateSettings={engine.updateSettings}
        onRegenerateSessionName={engine.regenerateSessionName}
        onUpdateField={engine.updateField}
        onRemoveField={engine.removeField}
        onSaveDraft={() => void engine.saveDraft()}
        onSampleDetails={() => void engine.sampleDetailFields()}
        onPickDetailField={(fieldId) => void engine.pickDetailField(fieldId)}
        isSamplingDetails={engine.isSamplingDetails}
        onUpdateDetailField={engine.updateDetailField}
        onRemoveDetailField={engine.removeDetailField}
        onAddDetailField={engine.addDetailField}
        onResetDetailFields={engine.resetDetailFields}
        onSelectQueueSource={engine.selectQueueSource}
        onDiscoverUrls={(seed, filter) => void engine.discoverUrls(seed, filter)}
        onImportUrlList={engine.importUrlList}
        onUpdateQueueFilter={engine.updateQueueFilter}
        onPickPreAction={(type) => void engine.pickPreAction(type)}
        onAddWaitAction={engine.addWaitPreAction}
        onRemovePreAction={engine.removePreAction}
      />

      <SettingsDrawer
        open={settingsOpen}
        settings={engine.extensionSettings}
        incognitoAllowed={engine.incognitoAllowed}
        builtInAiAvailability={engine.builtInAiAvailability}
        isBuiltInAiDownloading={engine.isBuiltInAiDownloading}
        builtInAiProgress={engine.builtInAiProgress}
        onDownloadBuiltInAi={() => void engine.downloadBuiltInAi()}
        storageSummary={engine.storageSummary}
        activeSessionId={engine.activeSession?.id ?? null}
        grantedOrigins={engine.grantedOrigins}
        isRunning={engine.isRunning}
        onClose={() => setSettingsOpen(false)}
        onUpdate={engine.updateExtensionSettings}
        onReset={engine.resetExtensionSettings}
        onClearHistory={engine.clearHistory}
        onDownloadLogs={engine.downloadLogs}
        onRefreshStorage={() => void engine.refreshStorageSummary()}
        onOpenExtensionSettings={() => void engine.openExtensionSettings()}
        onRevokeOrigin={(origin) => void engine.revokeSiteOrigin(origin)}
        onRevokeAllOrigins={() => void engine.revokeAllSiteOrigins()}
      />
    </div>
  );
};
