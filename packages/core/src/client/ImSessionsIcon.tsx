/** The sidebar entry icon of the superagent-lite sessions page. */
import type { ReactNode } from 'react'
import { IconHubOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the default hub glyph at the size the sidebar asks for.
 * @param props - the sidebar's icon share.
 * @returns the icon element.
 */
export function ImSessionsIcon({
  size,
}: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconHubOutlineRegular size={size} />
}
