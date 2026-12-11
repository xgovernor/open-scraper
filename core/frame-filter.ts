import type { FrameInfo } from '../shared/protocol';

/**
 * Known advertising, analytics, telemetry, consent-banner, chat-widget, and
 * bot-check iframe hostnames (matched by exact host or subdomain suffix).
 */
const AD_ANALYTICS_HOST_SUFFIXES: readonly string[] = [
  // Google Ads, DoubleClick, AdSense, Analytics, Tag Manager, Funding Choices
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'googletagservices.com',
  'googletagmanager.com',
  'google-analytics.com',
  'analytics.google.com',
  'adservice.google.com',
  'ampproject.net',
  'safeframe.googlesyndication.com',
  'tpc.googlesyndication.com',
  'fundingchoicesmessages.google.com',
  'pagead2.googlesyndication.com',
  // Meta / Facebook / Instagram / TikTok / X / LinkedIn / Pinterest trackers & pixels
  'connect.facebook.net',
  'facebook.com',
  'fbcdn.net',
  'ads.linkedin.com',
  'px.ads.linkedin.com',
  'platform.twitter.com',
  'analytics.tiktok.com',
  'ct.pinterest.com',
  // Major programmatic ad exchanges & SSPs / DSPs
  'amazon-adsystem.com',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'adnxs.com',
  'casalemedia.com',
  'indexww.com',
  '3lift.com',
  'sharethrough.com',
  'smartadserver.com',
  'adform.net',
  'adsrvr.org',
  'rlcdn.com',
  'id5-sync.com',
  'crwdcntrl.net',
  'bidswitch.net',
  'lijit.com',
  'sovrn.com',
  'yieldmo.com',
  'teads.tv',
  'medianet.com',
  'media.net',
  'mgid.com',
  'revcontent.com',
  'adroll.com',
  'quantserve.com',
  'scorecardresearch.com',
  'moatads.com',
  'doubleverify.com',
  'adsafeprotected.com',
  'omtrdc.net',
  'demdex.net',
  'krxd.net',
  'bluekai.com',
  'agkn.com',
  'tapad.com',
  'liadm.com',
  'pippio.com',
  'exelator.com',
  'mathtag.com',
  'turn.com',
  'bing.com',
  'bat.bing.com',
  'clarity.ms',
  // Analytics, session replay, A/B testing & telemetry
  'hotjar.com',
  'fullstory.com',
  'mouseflow.com',
  'crazyegg.com',
  'optimizely.com',
  'segment.io',
  'segment.com',
  'mixpanel.com',
  'amplitude.com',
  'heap.io',
  'heapanalytics.com',
  'newrelic.com',
  'nr-data.net',
  'datadoghq.com',
  'sentry.io',
  // Consent management, support chat widgets & verification badges
  'cookielaw.org',
  'onetrust.com',
  'cookiebot.com',
  'trustarc.com',
  'consensu.org',
  'sp-prod.net',
  'privacy-mgmt.com',
  'intercom.io',
  'intercomcdn.com',
  'drift.com',
  'driftt.com',
  'zendesk.com',
  'zdassets.com',
  'crisp.chat',
  'tawk.to',
  'livechatinc.com',
  'hubspot.com',
  'hs-scripts.com',
  'hsforms.net',
  'recaptcha.net',
  'hcaptcha.com',
  'challenges.cloudflare.com'
];

const AD_ANALYTICS_HOST_PATTERNS: readonly RegExp[] = [
  /(^|\.)ads?\d*\./i,
  /(^|\.)adserver\./i,
  /(^|\.)adservice\./i,
  /(^|\.)analytics\./i,
  /(^|\.)metrics\./i,
  /(^|\.)telemetry\./i,
  /(^|\.)pixel\./i,
  /(^|\.)tracker\./i,
  /(^|\.)tracking\./i,
  /(^|\.)tagmanager\./i,
  /(^|\.)gtm\./i,
  /(^|\.)prebid\./i,
  /(^|\.)consent\./i
];

const AD_ANALYTICS_URL_PATTERNS: readonly RegExp[] = [
  /\/(safeframe|pagead|gampad|gtag|gtm\.html|fbevents|tr\/|pixel|beacon|sync_iframe|usync|usersync|cookie_sync)\b/i,
  /\/recaptcha\/(api2|enterprise)\b/i,
  /\/cdn-cgi\/challenge-platform\b/i
];

function extractNormalizedHost(frame: Pick<FrameInfo, 'hostname' | 'url'>): string {
  if (frame.hostname && frame.hostname.trim()) {
    return frame.hostname.trim().toLowerCase().replace(/^www\./, '');
  }
  try {
    return new URL(frame.url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function isAdOrAnalyticsHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^www\./, '');
  if (!clean) return false;

  for (const suffix of AD_ANALYTICS_HOST_SUFFIXES) {
    if (clean === suffix || clean.endsWith(`.${suffix}`)) {
      return true;
    }
  }

  for (const pattern of AD_ANALYTICS_HOST_PATTERNS) {
    if (pattern.test(clean)) return true;
  }

  return false;
}

export function isAdOrAnalyticsFrame(frame: Pick<FrameInfo, 'hostname' | 'url'>): boolean {
  const host = extractNormalizedHost(frame);
  if (host && isAdOrAnalyticsHost(host)) return true;

  if (frame.url) {
    for (const pattern of AD_ANALYTICS_URL_PATTERNS) {
      if (pattern.test(frame.url)) return true;
    }
  }

  return false;
}

export function filterPromptableFrames(
  frames: FrameInfo[],
  skipAdAnalyticsFrames: boolean
): FrameInfo[] {
  if (!skipAdAnalyticsFrames) return frames;
  return frames.filter((frame) => !isAdOrAnalyticsFrame(frame));
}
