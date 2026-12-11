export { cleanJsonLdText } from './detail/detail-jsonld';
export { extractArticleBody, extractReadableText, findContentRoot } from './detail/detail-dom';
export { resolveByLabelAnchor } from './detail/detail-kv';
export { buildDetailFieldFromElement, selectorCandidates } from './detail/detail-selectors';
export { suggestDetailFields } from './detail/detail-suggest';
export { extractDetailRecord } from './detail/detail-extract';
export {
  mergeDetailFieldSamples,
  mergeDetailSamplesWithPreview,
  type DetailSamplePage,
  type MergedDetailSampleResult
} from './detail/detail-merge';
