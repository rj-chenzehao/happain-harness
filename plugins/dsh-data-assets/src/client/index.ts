import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { DataAssetsIcon, DataAssetsPage } from './page.tsx'

const NS = 'happain.data-assets'
const PANEL_ID = 'data-assets' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Data assets navigation text. */
    'happain.data-assets': 'panel'
  }
}

/** Client services required by the data assets navigation and panel. */
export const inject = ['locale', 'slots']

/**
 * Contributes the data assets panel and the sidebar entry that opens it.
 * @param ctx - Browser Cordis context providing localization and UI slots.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, {
    zh: { panel: '数据资产' },
    en: { panel: 'Data assets' },
  }))
  const t = ctx.locale.bind(NS)

  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID,
  }, DataAssetsPage)))
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 11, locale: NS, label: () => t('panel'),
  }, DataAssetsIcon)))
}
