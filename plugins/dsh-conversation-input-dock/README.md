# Composer templates

English | [中文](README.zh.md)

A standalone DeepSeek Harness bundle that adds a small row of template buttons to
the composer. It is a pure Client plugin: no Host behavior, no external npm
dependencies, and no changes to the Harness source checkout.

## What it does

- Registers one entry in the `conversation.input.dock` slot (the full-width strip
  directly above the composer card).
- Renders three buttons that name both the template and its content: **模板 A ·
  需求表单**, **模板 B · JSON 工单**, and **模板 C · 验收清单** (English: Template
  A · Requirements, Template B · JSON ticket, Template C · Checklist), each with
  a tooltip describing the format it inserts.
- Clicking a button calls the current session's `inputActions.setDraft(text)`
  through the slot props, replacing the whole composer draft with a preset
  structured form:
  - Template A — requirements form as a Markdown table.
  - Template B — task ticket as a JSON object.
  - Template C — acceptance checklist as a Markdown task list.
- The draft remains an ordinary draft afterwards: the user can keep editing and
  send it with the normal send button or Enter.
- Replacing is destructive, so a draft that already has text needs two clicks:
  the first announces what would be lost, the second applies the template.
- The buttons are disabled while a message is being sent, since the composer is
  read-only in that phase.
- A short status line reports the confirmation request or the applied template
  and disappears after a few seconds.

## How it works

`package.json` declares `dsh.bundle.patch` (the Loader row) and
`dsh.client.platform: "web"`, so the Host loads `client.js` into the page as a
dynamic Client module. That module registers a lazy factory, registers its
locale dictionaries through the Client `locale` service, and registers the row
component through `ctx.slots.inject` / `ctx.slots.register` on its own context,
so unloading the plugin removes both. Styling uses only host theme tokens
(`--dsw-alias-*`, `--dsw-radius-*`) and is delivered as a package stylesheet
declared in the module's `meta()`.

No React copy, no CDN script, no `document.body` writes, no other plugin's DOM
is read.

## Install

Install this directory as a local bundle from **Plugins → Add plugin**, or let an
agent call `plugin_manager` with `install_bundle` and this directory path. The
row id is `conversation-input-dock-templates`; the package name is
`@local/dsh-conversation-input-dock`.

## Verify

1. Open a session in the Web GUI and look at the strip just above the composer:
   three buttons appear on the same width axis as the dock rows above them.
2. With an empty composer, click **模板 A · 需求表单** — the draft becomes the
   Markdown requirements form and the status line confirms it.
3. Type additional text in the composer, then send: the edited form is what gets
   sent.
4. With a non-empty draft, click **模板 B · JSON 工单** once — the status line
   asks for confirmation and the chip is outlined; click it again to apply the
   JSON ticket. Clicking **模板 C · 验收清单** instead moves the confirmation to
   that chip without changing the draft.

## Limitations

- A template replaces the whole draft; it never merges with existing text, and
  inline references or quotes in that draft go with it.
- The plugin does not return keyboard focus to the composer, so click into the
  input to continue typing.
- Form bodies are localized through the same locale namespace as the buttons:
  Chinese for `zh`, English for `en` and for every locale that falls back to it.
