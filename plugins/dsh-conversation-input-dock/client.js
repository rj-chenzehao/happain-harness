/**
 * Composer template dock for DeepSeek Harness.
 *
 * Renders one row of template buttons in the `conversation.input.dock` slot
 * (the full-width strip directly above the composer card). A click calls the
 * session's `inputActions.setDraft(text)`, replacing the composer draft with a
 * preset structured form; the draft stays an ordinary editable draft afterwards.
 *
 * Replacing is destructive: when the draft already holds text, the first click
 * only announces what would happen, and the second click applies it.
 *
 * Everything is a registration on this plugin's own Client context, so
 * unloading the plugin (or HMR) removes the slot entry and its locale dict.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-conversation-input-dock',
  meta() {
    return {
      stylesheets: {
        'input-dock-templates.css': {
          text: () => `
/* Full-width strip aligned with the composer card, like the shipped dock rows. */
[data-dsh-input-dock-templates] {
  box-sizing: border-box;
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0 auto;
  padding: 0 12px;
  width: calc(
    100% -
    var(--dsh-composer-side-clearance, 16px) -
    var(--dsh-composer-side-clearance, 16px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px)
  );
  max-width: calc(
    var(--dsh-composer-card-max-width, 912px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px) -
    var(--dsh-composer-dock-inset, 8px)
  );
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

[data-dsh-input-dock-templates] .dshid-button {
  box-sizing: border-box;
  flex: none;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background-color: var(--dsw-alias-bg-layer-2);
  background-image: none;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: color 120ms ease, border-color 120ms ease, background-image 120ms ease;
}

@media (hover: hover) {
  [data-dsh-input-dock-templates] .dshid-button:hover:not(:disabled) {
    background-image: linear-gradient(
      var(--dsw-alias-interactive-bg-hover),
      var(--dsw-alias-interactive-bg-hover)
    );
    color: var(--dsw-alias-label-primary);
  }
}

/* First click with a non-empty draft: the chip that asks for confirmation. */
[data-dsh-input-dock-templates] .dshid-button[data-pending='true'] {
  border-color: var(--dsw-alias-state-warn-primary);
  background-image: linear-gradient(
    var(--dsw-alias-interactive-bg-hover),
    var(--dsw-alias-interactive-bg-hover)
  );
  color: var(--dsw-alias-label-primary);
}

[data-dsh-input-dock-templates] .dshid-button:focus-visible {
  outline: var(--dsw-focus-ring-width) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}

[data-dsh-input-dock-templates] .dshid-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

[data-dsh-input-dock-templates] .dshid-status {
  flex: 1 1 auto;
  margin-left: auto;
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  [data-dsh-input-dock-templates] .dshid-button {
    transition: none;
  }
}
`,
        },
      },
    }
  },
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'conversationInputDock'

    /** Visible labels plus the form text each button writes into the draft. */
    const messages = {
      zh: {
        groupLabel: '插入模板',
        templateA: '模板 A · 需求表单',
        templateAHint: '以 Markdown 表格插入需求表单',
        templateB: '模板 B · JSON 工单',
        templateBHint: '以 JSON 对象插入任务工单',
        templateC: '模板 C · 验收清单',
        templateCHint: '以 Markdown 清单插入验收项',
        contentA: '需求表单',
        contentB: 'JSON 工单',
        contentC: '验收清单',
        confirmReplace: '当前草稿将被覆盖，再点一次「{name}」',
        applied: '已替换为「{name}」，可继续编辑发送',
        busy: '消息发送中，模板暂不可用',
        formA: `下面是需求表单，请按字段回复；未填写的字段先向我确认，不要自行假设，确认后再开始实现：

## 需求表单

| 字段 | 内容 |
| --- | --- |
| 目标 |  |
| 背景 |  |
| 范围 |  |
| 约束 |  |
| 验收标准 |  |`,
        formB: `下面是任务工单，请补全 JSON 字段后再执行；缺字段先向我确认，不要自行假设：

{
  "title": "",
  "background": "",
  "scope": [],
  "constraints": [],
  "acceptance": []
}`,
        formC: `下面是验收清单，请逐项确认；不明确的项目先向我确认：

### 验收清单

- [ ] 功能：？
- [ ] 边界：？
- [ ] 回归：？
- [ ] 文档：？`,
      },
      en: {
        groupLabel: 'Insert template',
        templateA: 'Template A · Requirements',
        templateAHint: 'Insert a requirements form as a Markdown table',
        templateB: 'Template B · JSON ticket',
        templateBHint: 'Insert a task ticket as a JSON object',
        templateC: 'Template C · Checklist',
        templateCHint: 'Insert acceptance items as a Markdown list',
        contentA: 'requirements form',
        contentB: 'JSON ticket',
        contentC: 'acceptance checklist',
        confirmReplace: 'This replaces the draft - click "{name}" again to confirm',
        applied: 'Replaced the draft with "{name}" - edit and send when ready',
        busy: 'Message is sending - templates are paused',
        formA: `Below is a requirements form. Answer field by field; ask me about any field you cannot infer instead of assuming, then start implementing:

## Requirements form

| Field | Value |
| --- | --- |
| Goal |  |
| Background |  |
| Scope |  |
| Constraints |  |
| Acceptance |  |`,
        formB: `Below is a task ticket. Fill in the JSON fields, then start; ask me about missing fields instead of assuming:

{
  "title": "",
  "background": "",
  "scope": [],
  "constraints": [],
  "acceptance": []
}`,
        formC: `Below is an acceptance checklist. Confirm each item; ask me about anything unclear:

### Acceptance checklist

- [ ] Function: ?
- [ ] Edge cases: ?
- [ ] Regression: ?
- [ ] Documentation: ?`,
      },
    }

    /** Button label, its tooltip, the confirmation name, and the form body key. */
    const TEMPLATES = [
      { key: 'a', label: 'templateA', hint: 'templateAHint', content: 'contentA', form: 'formA' },
      { key: 'b', label: 'templateB', hint: 'templateBHint', content: 'contentB', form: 'formB' },
      { key: 'c', label: 'templateC', hint: 'templateCHint', content: 'contentC', form: 'formC' },
    ]

    /**
     * The dock row. `t` is the locale seat, `inputActions` the session's input
     * facade, and `useInput` the published input state: `setDraft` replaces the
     * whole draft and leaves the editor editable, while the state tells the row
     * whether replacing would lose text and whether the editor is read-only.
     */
    function TemplateDock({ t, inputActions, useInput }) {
      const draftEmpty = useInput(state => state.draft.trim() === '')
      const busy = useInput(state => state.phase !== 'plain')
      const [feedback, setFeedback] = React.useState(null)
      React.useEffect(() => {
        if (feedback === null) return undefined
        const timer = setTimeout(() => { setFeedback(null) }, 4000)
        return () => { clearTimeout(timer) }
      }, [feedback])
      const ready = inputActions !== undefined && typeof inputActions.setDraft === 'function'
      if (!ready) return null

      const apply = (item) => {
        if (busy) return
        const confirming = feedback !== null
          && feedback.kind === 'confirm'
          && feedback.content === item.content
        if (!draftEmpty && !confirming) {
          setFeedback({ kind: 'confirm', content: item.content })
          return
        }
        inputActions.setDraft(t(item.form))
        setFeedback({ kind: 'applied', content: item.content })
      }

      const status = feedback === null
        ? busy ? t('busy') : ''
        : feedback.kind === 'confirm'
          ? t('confirmReplace', { name: t(feedback.content) })
          : t('applied', { name: t(feedback.content) })

      return h('div', {
        'data-dsh-input-dock-templates': '',
        role: 'group',
        'aria-label': t('groupLabel'),
      },
      TEMPLATES.map(item => h('button', {
        key: item.key,
        type: 'button',
        className: 'dshid-button',
        title: t(item.hint),
        disabled: busy,
        'data-pending': feedback !== null
          && feedback.kind === 'confirm'
          && feedback.content === item.content ? 'true' : undefined,
        onClick: () => { apply(item) },
      }, t(item.label))),
      h('span', {
        className: 'dshid-status',
        role: 'status',
        'aria-live': 'polite',
      }, status))
    }

    return {
      name: 'conversation-input-dock-templates',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, messages), 'input dock templates: locale')
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'input-dock-templates',
          order: 30,
          locale: NS,
        }, TemplateDock))
      },
    }
  },
})
