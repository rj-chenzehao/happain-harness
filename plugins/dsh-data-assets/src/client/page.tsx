import { IconDatabaseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { Card } from './card.tsx'
import css from './page.module.css'

/**
 * Renders the data assets panel inside the DSH main content area.
 * @returns The data assets card.
 */
export function DataAssetsPage() {
  return <section className={css.page}><Card>hello</Card></section>
}

/**
 * Renders the decorative database glyph for the data assets navigation row.
 * @param props - The sidebar's requested icon size.
 * @returns The database glyph.
 */
export function DataAssetsIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconDatabaseOutlineRegular size={size} />
}
