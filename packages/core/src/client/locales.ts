/**
 * Locale-owned copy of the superagent-lite sessions page. Chinese is the
 * owner copy; English registers the same dictionary so keys never leak.
 */

/** Dictionary namespace of this plugin. */
export const NS = 'superagentLiteUi'

/** Chinese copy and key source. */
export const zh = {
  panel: 'superagent-lite',
  title: 'superagent-lite',
  refresh: '刷新',
  listLabel: 'IM 会话',
  loading: '正在读取 IM 会话…',
  loadFailed: '无法读取 IM 会话列表。',
  failedDetail: '原因：{error}',
  retry: '重试',
  empty: '当前没有由 dsh-im 托管的会话。',
  openSession: '打开会话：{name}',
  router: 'Router',
} as const

/** English environment registers the same Chinese copy, so keys never leak. */
export const en = zh

/** Dictionary key of this plugin's copy. */
export type SuperagentLiteUiKey = keyof typeof zh
