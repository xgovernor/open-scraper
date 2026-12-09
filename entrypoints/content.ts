import { PROTOCOL_VERSION } from '../shared/protocol';
import type { BackgroundToContentMessage, ContentToBackgroundResponse } from '../shared/protocol';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  main() {
    browser.runtime.onMessage.addListener((message: BackgroundToContentMessage) => {
      if (message?.type !== 'CONTENT_PING') return;
      const response: ContentToBackgroundResponse = {
        type: 'CONTENT_PONG',
        version: PROTOCOL_VERSION,
        pageUrl: window.location.href,
        pageTitle: document.title || window.location.href
      };
      return Promise.resolve(response);
    });
  }
});
