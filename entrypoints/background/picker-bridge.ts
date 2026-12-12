import { parsePermissionRequiredError } from '../../shared/permissions';
import {
  isPickerResultMessage,
  type BackgroundToContentMessage,
  type ContentPickerResultMessage,
  type DashboardPickActionResponse,
  type DashboardPickDetailFieldResponse,
  type DashboardPickListColumnResponse,
  type DashboardPickNextResponse,
  type DashboardStartPickerResponse,
  type Result
} from '../../shared/protocol';
import type { ContainerDna, FieldDef } from '../../shared/types';
import { sendToTab } from './frames';
import { bgT, focusDashboardWindow, focusTab, toErrorMessage } from './tab-ops';

async function runPicker<T>(
  tabId: number,
  mode: 'item' | 'next' | 'detail' | 'action' | 'column',
  contentMessage: BackgroundToContentMessage,
  timeoutErrorKey: string,
  mapSuccess: (message: Extract<ContentPickerResultMessage, { ok: true }>, senderFrameId?: number) => T | null,
  frameId?: number
): Promise<Result<T>> {
  return await new Promise((resolve) => {
    let done = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: Result<T>) => {
      if (done) return;
      done = true;
      if (timeout) clearTimeout(timeout);
      browser.runtime.onMessage.removeListener(listener);
      void focusDashboardWindow();
      resolve(result);
    };
    timeout = setTimeout(() => {
      void bgT(timeoutErrorKey).then((error) => finish({ ok: false, error }));
    }, 120000);
    const listener = (message: unknown, sender: any) => {
      if (sender?.id !== browser.runtime.id) return;
      if (sender?.tab?.id !== tabId) return;
      if (!isPickerResultMessage(message)) return;
      if (message.mode && message.mode !== mode) return;
      if (!message.ok) {
        finish({ ok: false, error: message.error });
        return;
      }
      const mapped = mapSuccess(message, typeof sender?.frameId === 'number' ? sender.frameId : undefined);
      if (mapped !== null) finish({ ok: true, value: mapped });
    };
    browser.runtime.onMessage.addListener(listener);
    void sendToTab(tabId, contentMessage, frameId)
      .then(() => focusTab(tabId))
      .catch(async (error) => {
        const raw = toErrorMessage(error);
        if (parsePermissionRequiredError(raw)) {
          finish({ ok: false, error: raw });
          return;
        }
        finish({ ok: false, error: await bgT('background.couldNotStartPicker', { error: raw }) });
      });
  });
}

export async function startItemPicker(tabId: number, frameId?: number): Promise<DashboardStartPickerResponse> {
  const promptText = await bgT('picker.promptItem');
  return runPicker(
    tabId,
    'item',
    { type: 'CONTENT_START_PICKER', promptText },
    'background.itemPickerTimeout',
    (msg, senderFrameId) => {
      if (!msg.preview) return null;
      const effFrameId = frameId ?? senderFrameId;
      if (effFrameId && effFrameId > 0) {
        return {
          preview: {
            ...msg.preview,
            frameId: effFrameId,
            frameUrl: msg.preview.pageUrl,
            sourceKind: msg.preview.sourceKind === 'shadow' ? 'shadow' : 'iframe'
          }
        };
      }
      return { preview: msg.preview };
    },
    frameId
  );
}

export async function startNextPicker(tabId: number, frameId?: number): Promise<DashboardPickNextResponse> {
  const promptText = await bgT('picker.promptNext');
  return runPicker(
    tabId,
    'next',
    { type: 'CONTENT_PICK_NEXT', promptText },
    'background.nextPickerTimeout',
    (msg) => (msg.nextSelector ? { nextSelector: msg.nextSelector, nextDna: msg.nextDna } : null),
    frameId
  );
}

export async function startDetailFieldPicker(
  tabId: number,
  frameId?: number
): Promise<DashboardPickDetailFieldResponse> {
  const promptText = await bgT('picker.promptDetail');
  return runPicker(
    tabId,
    'detail',
    { type: 'CONTENT_PICK_DETAIL_FIELD', promptText },
    'background.detailPickerTimeout',
    (msg) => (msg.detailField ? { field: msg.detailField, sampleValue: msg.sampleValue ?? '' } : null),
    frameId
  );
}

export async function startActionPicker(tabId: number, frameId?: number): Promise<DashboardPickActionResponse> {
  const promptText = await bgT('picker.promptAction');
  return runPicker(
    tabId,
    'action',
    { type: 'CONTENT_PICK_ACTION', promptText },
    'background.nextPickerTimeout',
    (msg) =>
      msg.actionSelector
        ? { selector: msg.actionSelector, dna: msg.actionDna, label: msg.actionLabel ?? 'Click' }
        : null,
    frameId
  );
}

export async function startListColumnPicker(
  tabId: number,
  itemSelector: string,
  itemDna?: ContainerDna,
  existingFields?: FieldDef[],
  frameId?: number
): Promise<DashboardPickListColumnResponse> {
  const promptText = await bgT('picker.promptColumn');
  return runPicker(
    tabId,
    'column',
    { type: 'CONTENT_PICK_LIST_COLUMN', itemSelector, itemDna, existingFields, promptText },
    'background.itemPickerTimeout',
    (msg) => (msg.detailField ? { field: msg.detailField, sampleValue: msg.sampleValue ?? '' } : null),
    frameId
  );
}
