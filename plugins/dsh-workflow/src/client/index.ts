/** Register the localized workflow panel in the DSH shell. @module */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { IconBranchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { createElement, useSyncExternalStore } from 'react'
import { WorkflowPage } from './page.tsx'
import { en, zh } from './locale.ts'

const ns = 'happain.workflow'
const panel = 'happain-workflow' as MainPanelId
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'happain.workflow': keyof typeof en }
}
export const inject = ['locale', 'slots']

/** Install reversible shell contributions. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(ns, { en, zh }))
  const t = ctx.locale.bind(ns)
  const subscribe = (notify: () => void) => ctx.locale.subscribe(notify)
  function Page() {
    useSyncExternalStore(subscribe, () => t('panel'))
    return createElement(WorkflowPage, { t })
  }
  const icon = ({ size }: PropsRuntime<'sidebar.panellist'>) => createElement(IconBranchOutlineRegular, { size })
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel }, Page)))
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: panel, order: 12, locale: ns, label: () => t('panel') }, icon)))
}
