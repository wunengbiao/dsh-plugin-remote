// dsh-plugin-remote — client half.
//
// One settings page does the whole job: manage hosts, connect, watch the remote
// runtime come up, browse its sessions, map its ports, and open the REMOTE DSH
// UI in an embedded frame. There is no IDE, no local file tree and no mirror —
// those belong to the remote DSH, which renders itself.
window.__ModuleLoader__.load({
  id: 'dsh-plugin-remote',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')
    const h = React.createElement
    const NAME = 'dsh-plugin-remote'
    const PREFIX = '/dsh-plugin-remote'
    const zh = !(typeof navigator !== 'undefined' && /^en/i.test(String(navigator.language || '')))
    const tr = (cn, en) => (zh ? cn : en)

    // Design tokens, with the same fallbacks dsh-remote uses so the page follows
    // the harness theme instead of shipping its own palette.
    const v = (name, fallback) => 'var(' + name + ', ' + fallback + ')'
    const T = {
      bg: v('--dsw-alias-bg-layer-2', 'rgba(128,128,128,0.07)'),
      bg2: v('--dsw-alias-interactive-bg-hover', 'rgba(128,128,128,0.10)'),
      border: v('--dsw-alias-border-l2', 'rgba(128,128,128,0.35)'),
      borderStrong: v('--dsw-alias-border-l3', 'rgba(128,128,128,0.5)'),
      label: v('--dsw-alias-label-primary', '#e4e4e7'),
      muted: v('--dsw-alias-label-tertiary', 'rgba(128,128,128,0.75)'),
      primary: v('--dsw-alias-button-primary-fill', '#2563eb'),
      primaryText: v('--dsw-alias-label-primary-foreground', '#fff'),
      danger: v('--dsw-static-red-500', '#e06c75'),
      ok: v('--dsw-static-green-500', '#4caf7d'),
      warn: v('--dsw-static-yellow-500', '#e6c07b'),
      mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    }
    const S = {
      // Wraps: the settings modal is often ~600px wide, where a fixed 260px host
      // column plus the detail column does not fit and the actions get clipped.
      // The settings section is a full-width page: both columns share the row instead of a
      // narrow 260px list leaving dead space on the right.
      wrap: { display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start', width: '100%', boxSizing: 'border-box', minHeight: 420, color: T.label, fontSize: 13 },
      col: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 },
      card: { border: '1px solid ' + T.border, borderRadius: 8, padding: 12, background: T.bg },
      row: { display: 'flex', gap: 8, alignItems: 'center' },
      input: { padding: '6px 8px', borderRadius: 6, border: '1px solid ' + T.border, background: 'transparent', color: T.label, fontSize: 13, width: '100%', boxSizing: 'border-box' },
      btn: { padding: '5px 10px', borderRadius: 6, border: '1px solid ' + T.border, background: 'transparent', color: T.label, cursor: 'pointer', fontSize: 13 },
      btnPrimary: { padding: '5px 10px', borderRadius: 6, border: '1px solid transparent', background: T.primary, color: T.primaryText, cursor: 'pointer', fontSize: 13 },
      btnDanger: { padding: '5px 10px', borderRadius: 6, border: '1px solid ' + T.border, background: 'transparent', color: T.danger, cursor: 'pointer', fontSize: 13 },
      btnSm: { padding: '2px 7px', fontSize: 12, borderRadius: 5, border: '1px solid ' + T.border, background: 'transparent', color: T.label, cursor: 'pointer' },
      muted: { color: T.muted },
      dot: (color) => ({ width: 8, height: 8, borderRadius: 4, background: color, flex: '0 0 auto' }),
      list: { maxHeight: 300, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 },
      rowItem: { display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 8px', border: '1px solid ' + T.border, borderRadius: 6, cursor: 'pointer' },
      pre: { fontFamily: T.mono, fontSize: 11.5, lineHeight: 1.45, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 320, overflow: 'auto', background: T.bg2, padding: 10, borderRadius: 6 },
      tabs: { display: 'flex', gap: 4, flexWrap: 'wrap' },
      tab: (active) => ({ padding: '4px 10px', borderRadius: 6, fontSize: 12.5, cursor: 'pointer', border: '1px solid ' + (active ? T.borderStrong : 'transparent'), background: active ? T.bg2 : 'transparent', color: active ? T.label : T.muted }),
      host: { flex: '1 1 340px', minWidth: 260, maxWidth: 'none' },
      grow: { flex: '2 1 460px', minWidth: 0 },
      field: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 },
      frame: { width: '100%', height: 720, border: '1px solid ' + T.border, borderRadius: 8, background: '#fff' },
      badge: (color) => ({ fontSize: 11, padding: '1px 6px', borderRadius: 999, border: '1px solid ' + color, color, whiteSpace: 'nowrap' }),
    }

    // Root-relative plugin routes resolve against the page's base directory so a
    // prefixed deployment (reverse proxy) keeps working.
    function apiPath(path) {
      const base = typeof document !== 'undefined' ? document.baseURI : ''
      if (!base) return path
      try {
        const url = new URL(base)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return path
        return new URL('.', url).pathname + path.replace(/^\/+/, '')
      } catch {
        return path
      }
    }

    /** The streaming route for one host + session. */
    function watchUrl(hostId, sessionId) {
      return apiPath(PREFIX + '/watch?id=' + encodeURIComponent(hostId) + '&session=' + encodeURIComponent(sessionId))
    }

    /** The prompt route for one host + session. */
    function promptUrl(hostId, sessionId) {
      return apiPath(PREFIX + '/prompt?id=' + encodeURIComponent(hostId) + '&session=' + encodeURIComponent(sessionId))
    }

    async function api(method, path, body, signal) {
      const opts = { method, headers: {}, credentials: 'same-origin', ...(signal ? { signal } : {}) }
      if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body) }
      const res = await fetch(apiPath(path), opts)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(String((data && (data.error || data.message)) || ('HTTP ' + res.status)))
      return data
    }

    /** Drawer chrome: a floating panel beside the sidebar, above the frame. */
    const DRAWER_CSS = [
      '.dpr-drawer-layer{position:fixed;inset:0;z-index:180}',
      '.dpr-drawer-backdrop{position:absolute;inset:0;background:rgba(8,10,14,.28)}',
      '.dpr-drawer{position:absolute;left:280px;top:56px;bottom:56px;width:min(560px, calc(100vw - 320px));display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l3);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 18px 48px rgba(0,0,0,.28);overflow:hidden}',
      '@media (max-width: 900px){.dpr-drawer{left:12px;right:12px;width:auto}}',
      '.dpr-foot-label{white-space:nowrap}',
      '.dpr-sidebar-group{display:flex;flex-direction:column;gap:1px;padding:6px 6px 2px;margin-top:4px;border-top:1px solid var(--dsw-alias-border-l2)}',
      '.dpr-sidebar-group-head{padding:2px 8px 4px;font-size:11px;letter-spacing:.02em;color:var(--dsw-alias-label-tertiary);text-transform:none}',
      '.dpr-sidebar-row{display:flex;align-items:center;gap:6px;width:100%;padding:5px 8px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;text-align:left;cursor:pointer}',
      '.dpr-sidebar-row:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dpr-sidebar-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}',
      '.dpr-sidebar-dot[data-running="true"]{background:var(--dsw-static-green-500,#4caf7d)}',
      '.dpr-sidebar-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-sidebar-host{flex:none;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-tertiary)}',
    ].join('\n')

    const STATE_COLORS = { ready: T.ok, error: T.danger, idle: T.muted, disconnected: T.muted }

    function stateColor(state) {
      if (state === 'ready') return T.ok
      if (state === 'error') return T.danger
      if (state === 'connecting' || state === 'installing' || state === 'starting' || state === 'probing') return T.warn
      return T.muted
    }

    /** `installing 42%` while the bundle uploads, plain state otherwise. */
    function stateText(host) {
      const state = (host && host.runtime && host.runtime.state) || 'idle'
      const runtime = host && host.runtime ? host.runtime : null
      const progress = runtime && typeof runtime.progress === 'number' ? runtime.progress : 0
      const label = stateLabel(state)
      return state === 'installing' && progress > 0 ? label + ' ' + progress + '%' : label
    }

    function stateLabel(state) {
      const map = {
        ready: tr('已连接', 'connected'),
        error: tr('出错', 'error'),
        idle: tr('未连接', 'not connected'),
        disconnected: tr('已断开', 'disconnected'),
        connecting: tr('连接中…', 'connecting'),
        probing: tr('探测中…', 'probing'),
        installing: tr('安装运行时…', 'installing runtime'),
        starting: tr('启动远端 DSH…', 'starting remote DSH'),
      }
      return map[state] || state
    }

    function relTime(ms) {
      if (!ms) return ''
      const diff = Date.now() - ms
      if (diff < 60e3) return tr('刚刚', 'just now')
      if (diff < 3600e3) return Math.round(diff / 60e3) + tr(' 分钟前', 'm ago')
      if (diff < 86400e3) return Math.round(diff / 3600e3) + tr(' 小时前', 'h ago')
      return new Date(ms).toLocaleDateString()
    }

    // ── host editor ─────────────────────────────────────────────────────────
    const EMPTY_HOST = { name: '', host: '', port: 22, username: '', password: '', privateKeyPath: '', useAgent: false, backend: 'native', hostKeyMode: 'accept-new', useSshConfig: false, sshConfigName: '' }

    function HostForm({ value, onChange, onSubmit, onCancel, busy }) {
      const set = (key) => (event) => onChange({ ...value, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value })
      return h('div', { style: { ...S.card, display: 'flex', flexDirection: 'column', gap: 8 } },
        h('div', { style: S.row },
          h('label', { style: { ...S.field, flex: 1 } }, tr('名称', 'Name'), h('input', { style: S.input, value: value.name, onChange: set('name'), placeholder: 'prod-web' })),
          h('label', { style: { ...S.field, flex: 1 } }, tr('主机', 'Host'), h('input', { style: S.input, value: value.host, onChange: set('host'), placeholder: '10.0.0.5' })),
          h('label', { style: { ...S.field, width: 90 } }, tr('端口', 'Port'), h('input', { style: S.input, value: value.port, onChange: set('port'), inputMode: 'numeric' }))),
        h('div', { style: S.row },
          h('label', { style: { ...S.field, flex: 1 } }, tr('用户', 'User'), h('input', { style: S.input, value: value.username, onChange: set('username'), placeholder: 'root' })),
          h('label', { style: { ...S.field, flex: 1 } }, tr('密码（可选）', 'Password (optional)'), h('input', { style: S.input, type: 'password', value: value.password, onChange: set('password'), placeholder: tr('留空则用密钥/agent', 'empty = key/agent') })),
          h('label', { style: { ...S.field, width: 150 } }, tr('后端', 'Backend'), h('select', { style: S.input, value: value.backend, onChange: set('backend') },
            h('option', { value: 'native' }, 'native (ssh2)'),
            h('option', { value: 'openssh' }, 'openssh')))),
        h('div', { style: S.row },
          h('label', { style: { ...S.field, flex: 1 } }, tr('私钥路径（可选）', 'Private key (optional)'), h('input', { style: S.input, value: value.privateKeyPath, onChange: set('privateKeyPath'), placeholder: '~/.ssh/id_ed25519' })),
          h('label', { style: { ...S.field, width: 160 } }, tr('主机指纹策略', 'Host key policy'), h('select', { style: S.input, value: value.hostKeyMode, onChange: set('hostKeyMode') },
            h('option', { value: 'accept-new' }, 'accept-new'),
            h('option', { value: 'verify' }, 'verify'),
            h('option', { value: 'off' }, 'off'))),
          h('label', { style: { ...S.field, width: 120, justifyContent: 'flex-end' } }, h('span', { style: S.row }, h('input', { type: 'checkbox', checked: value.useAgent, onChange: set('useAgent') }), tr('用 ssh-agent', 'use agent')))),
        h('div', { style: S.row },
          h('button', { type: 'button', style: S.btnPrimary, disabled: busy, onClick: onSubmit }, busy ? tr('保存中…', 'saving…') : tr('保存主机', 'Save host')),
          h('button', { type: 'button', style: S.btn, onClick: onCancel }, tr('取消', 'Cancel'))))
    }

    /** A muted, wrapped explanation line used by the panels. */
    function sshHint(text) {
      return h('div', { style: { ...S.muted, fontSize: 11.5, lineHeight: 1.5 } }, text)
    }


    /** Split text into fenced-code and prose blocks (no markdown dependency). */
    function textBlocks(text) {
      const parts = String(text || '').split('```')
      const out = []
      parts.forEach((part, index) => {
        if (index % 2 === 1) {
          const lines = part.split('\n')
          const first = (lines[0] || '').trim()
          const body = lines.slice(1).join('\n')
          out.push({ kind: 'code', lang: /^[\w.+#-]{1,20}$/.test(first) ? first : '', text: body === '' ? part : body })
          return
        }
        if (part.trim() !== '') out.push({ kind: 'text', text: part })
      })
      return out
    }

    /** Render prose + fenced code without a markdown engine. */
    function richText(text, keyPrefix) {
      return textBlocks(text).map((block, index) => (block.kind === 'code'
        ? h('pre', { key: keyPrefix + '-' + index, style: S.pre }, block.text)
        : h('div', {
          key: keyPrefix + '-' + index,
          style: { whiteSpace: 'pre-wrap', lineHeight: 1.6, margin: index === 0 ? 0 : '6px 0 0' },
        }, block.text)))
    }

    const ROLE_META = {
      user: () => ({ label: tr('用户', 'user'), colour: T.primary }),
      assistant: () => ({ label: tr('助手', 'assistant'), colour: T.ok }),
      'tool-call': () => ({ label: tr('工具调用', 'tool call'), colour: T.warn }),
      'tool-result': () => ({ label: tr('工具结果', 'tool result'), colour: T.muted }),
    }

    /**
     * One remote message, rendered with local components.
     * @param {object} message - normalized transcript message.
     * @param {number} index - list index (key + label prefix).
     */
    function transcriptMessage(message, index) {
      const meta = ROLE_META[message.role] ? ROLE_META[message.role]() : { label: message.role, colour: T.muted }
      const body = []
      if (message.role === 'tool-call') {
        body.push(h('div', { key: 'args', style: { fontFamily: T.mono, fontSize: 11.5, color: T.muted, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
          message.name + ' ' + String(message.arguments || '').slice(0, 400)))
      } else if (message.role === 'tool-result') {
        const lines = String(message.text || '').split('\n')
        body.push(h('details', { key: 'result', style: { marginTop: 2 } },
          h('summary', { style: { cursor: 'pointer', color: T.muted, fontSize: 11.5 } },
            message.error ? tr('出错', 'error') : tr('输出', 'output') + ' · ' + lines.length + tr(' 行', ' lines')),
          h('pre', { style: S.pre }, String(message.text || '').slice(0, 4000))))
      } else {
        for (const [blockIndex, block] of (message.blocks || []).entries()) {
          if (block.type === 'reasoning') {
            body.push(h('details', { key: 'r' + blockIndex, style: { marginTop: blockIndex === 0 ? 0 : 6 } },
              h('summary', { style: { cursor: 'pointer', color: T.muted, fontSize: 11.5 } }, tr('思考过程', 'reasoning')),
              h('div', { style: { ...S.muted, fontSize: 12, whiteSpace: 'pre-wrap', lineHeight: 1.6, marginTop: 4 } }, block.text)))
            continue
          }
          if (block.type === 'tool-call') {
            body.push(h('div', { key: 'c' + blockIndex, style: { fontFamily: T.mono, fontSize: 11.5, color: T.muted, marginTop: 4 } },
              '→ ' + block.name + ' ' + String(block.arguments || '').slice(0, 300)))
            continue
          }
          if (block.type === 'image') {
            body.push(h('div', { key: 'i' + blockIndex, style: { ...S.muted, fontSize: 11.5 } }, tr('[图片]', '[image]') + ' ' + (block.attachment || '')))
            continue
          }
          body.push(h('div', { key: 't' + blockIndex, style: { marginTop: blockIndex === 0 ? 0 : 6 } }, richText(block.text, 'm' + index + 'b' + blockIndex)))
        }
      }
      return h('div', { key: 'msg-' + index, style: { ...S.card, background: 'transparent', marginBottom: 6, borderColor: T.border } },
        h('div', { style: { ...S.row, gap: 6, marginBottom: 4 } },
          h('span', { style: { ...S.badge(meta.colour), fontSize: 10.5 } }, meta.label),
          message.time ? h('span', { style: { ...S.muted, fontSize: 11 } }, new Date(message.time).toLocaleTimeString()) : null),
        body.length === 0 ? h('div', { style: S.muted }, '—') : body)
    }

    /**
     * The native transcript panel for one remote session.
     * @param {object} state - { sessionId, title, cwd, messages, error, loading }.
     * @param {Function} onClose - close handler.
     */
    function transcriptPanel(state, { onClose, onSend, draft, setDraft, sending }) {
      const messages = state.messages || []
      const composer = h('div', { style: { ...S.row, gap: 8, marginTop: 8, alignItems: 'flex-end', borderTop: '1px solid ' + T.border, paddingTop: 8 } },
        h('textarea', {
          value: draft,
          rows: 2,
          placeholder: tr('给这台机器上的会话发消息（远端执行）…', 'Message this remote session (runs on that host)…'),
          onChange: (event) => setDraft(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); onSend() }
          },
          style: { ...S.input, resize: 'vertical', minHeight: 40, fontFamily: 'inherit', lineHeight: 1.5 },
        }),
        h('button', {
          type: 'button',
          style: { ...S.btnPrimary, opacity: sending || draft.trim() === '' ? 0.55 : 1, flex: '0 0 auto', whiteSpace: 'nowrap' },
          disabled: sending || draft.trim() === '',
          onClick: onSend,
        }, sending ? tr('发送中…', 'sending…') : tr('发送', 'Send')))
      return h('div', { style: { ...S.card, marginTop: 10 } },
        h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 6 } },
          h('div', { style: { ...S.col, gap: 2, minWidth: 0 } },
            h('strong', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, state.title || state.sessionId),
            h('span', { style: { ...S.muted, fontSize: 11, fontFamily: T.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, state.cwd || '')),
          h('div', { style: S.row },
            h('span', { style: { ...S.muted, fontSize: 11.5 } }, messages.length + tr(' 条', ' msgs')),
            h('button', { type: 'button', style: S.btnSm, onClick: onClose }, tr('关闭', 'close')))),
        state.error ? h('div', { style: { color: T.warn, fontSize: 12 } }, state.error) : null,
        state.loading && messages.length === 0 ? h('div', { style: S.muted }, tr('读取远端会话…', 'reading remote session…')) : null,
        messages.length === 0 && !state.loading && !state.error ? h('div', { style: S.muted }, tr('这个会话还没有消息。', 'This session has no messages yet.')) : null,
        h('div', { style: { ...S.col, gap: 0, maxHeight: 460, overflow: 'auto', marginTop: 6 } },
          messages.map((message, index) => transcriptMessage(message, index))),
        composer)
    }



    /** Shared "which remote session is open" state (sidebar entry ⇄ conversation tab). */
    const remoteNav = {
      open: false,
      hostId: '',
      sessionId: '',
      listeners: new Set(),
      /** @param {object} patch - fields to change. */
      set (patch) {
        Object.assign(this, patch)
        for (const listener of this.listeners) listener()
      },
      /**
       * @param {() => void} listener - re-render callback.
       * @returns {() => void} unsubscribe.
       */
      subscribe (listener) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      },
    }



    // ── remote sessions as sidebar rows ──────────────────────────────────────
    /**
     * The host's session list is a host-rendered tree; the plugin cannot add rows to it
     * through a slot without replacing the whole browsing region. A small extra group is
     * therefore appended to that list, styled like its neighbours, so remote sessions are
     * visible in the sidebar next to local ones.
     */
    const remoteSidebar = { data: [], at: 0, timer: 0, observer: null }

    /** Collect connected hosts and their sessions (cached for 10s). */
    async function refreshRemoteSidebar (force) {
      const now = Date.now()
      if (!force && now - remoteSidebar.at < 10000) return
      remoteSidebar.at = now
      try {
        const hostData = await api('GET', PREFIX + '/hosts')
        const hosts = (hostData.hosts || []).filter((host) => host.runtime && host.runtime.state === 'ready')
        const rows = []
        for (const host of hosts.slice(0, 4)) {
          try {
            const data = await api('GET', PREFIX + '/sessions?id=' + encodeURIComponent(host.id) + '&limit=8')
            for (const row of (data.rows || []).slice(0, 5)) {
              rows.push({ hostId: host.id, hostName: host.name || host.host, sessionId: row.id, title: row.title || row.id, running: !!row.running, updatedAt: row.updatedAt })
            }
          } catch { /* one unreachable host must not empty the group */ }
        }
        remoteSidebar.data = rows
      } catch {
        remoteSidebar.data = []
      }
      mountRemoteSidebar(remoteSidebar.data)
    }

    /** Render (or remove) the extra group inside the sidebar's session list. */
    function mountRemoteSidebar (rows) {
      if (typeof document === 'undefined') return
      const existing = document.getElementById('dpr-sidebar-group')
      const list = document.querySelector('[class*="listArea"]') ?? document.querySelector('[class*="treeBody"]')
      if (list === null) { if (existing !== null) existing.remove(); return }
      if (rows.length === 0) { if (existing !== null) existing.remove(); return }
      // Build OFF-DOM: mutating the list in place would re-trigger the observer that
      // watches it, which looped the renderer.
      const group = document.createElement('div')
      group.id = 'dpr-sidebar-group'
      group.className = 'dpr-sidebar-group'
      const head = document.createElement('div')
      head.className = 'dpr-sidebar-group-head'
      head.textContent = tr('远程会话', 'Remote sessions')
      group.appendChild(head)
      for (const row of rows) {
        const item = document.createElement('button')
        item.type = 'button'
        item.className = 'dpr-sidebar-row'
        item.title = row.hostName + ' · ' + row.title
        const dot = document.createElement('span')
        dot.className = 'dpr-sidebar-dot'
        if (row.running) dot.dataset.running = 'true'
        const label = document.createElement('span')
        label.className = 'dpr-sidebar-label'
        label.textContent = row.title
        const host = document.createElement('span')
        host.className = 'dpr-sidebar-host'
        host.textContent = row.hostName
        item.append(dot, label, host)
        item.addEventListener('click', () => remoteNav.set({ open: true, hostId: row.hostId, sessionId: row.sessionId }))
        group.appendChild(item)
      }
      if (existing !== null) existing.remove()
      // At the TOP of the list: appended at the end it sat below dozens of local sessions.
      list.insertBefore(group, list.firstChild)
    }

    /** Keep the group in place across host re-renders, and refresh it periodically. */
    function watchRemoteSidebar () {
      if (typeof document === 'undefined') return
      if (remoteSidebar.timer === 0) {
        remoteSidebar.timer = window.setInterval(() => { void refreshRemoteSidebar(true) }, 15000)
      }
      if (remoteSidebar.observer === null && typeof MutationObserver === 'function') {
        // Only notice that our group disappeared; rebuilding on every mutation (including
        // our own) starved the renderer.
        let pending = 0
        const observer = new MutationObserver(() => {
          if (remoteSidebar.data.length === 0) return
          if (document.getElementById('dpr-sidebar-group') !== null) return
          if (pending !== 0) return
          pending = window.setTimeout(() => {
            pending = 0
            if (document.getElementById('dpr-sidebar-group') === null) mountRemoteSidebar(remoteSidebar.data)
          }, 400)
        })
        observer.observe(document.body, { childList: true, subtree: true })
        remoteSidebar.observer = observer
      }
    }

    // ── the sidebar entry ────────────────────────────────────────────────────
    /** The glyph used by the sidebar shortcut and the drawer header. */
    function remoteGlyph() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, 'aria-hidden': 'true' },
        h('rect', { x: 1.6, y: 2.4, width: 12.8, height: 8.4, rx: 1.6 }),
        h('path', { d: 'M5.4 13.6h5.2M8 10.8v2.8' }),
        h('circle', { cx: 5.2, cy: 6.6, r: 1.1, fill: 'currentColor', stroke: 'none' }),
        h('path', { d: 'M9.4 5.6h3.2M9.4 7.8h2.2' }))
    }

    /**
     * A button at the sidebar foot: opens the remote-session drawer.
     * @returns {Function} React component.
     */
    function RemoteSidebarAction() {
      const [, bump] = React.useState(0)
      React.useEffect(() => remoteNav.subscribe(() => bump((n) => n + 1)), [])
      return h('button', {
        type: 'button',
        className: 'dpr-foot-action',
        title: tr('远程会话', 'Remote sessions'),
        'aria-label': tr('远程会话', 'Remote sessions'),
        onClick: () => remoteNav.set({ open: !remoteNav.open }),
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
          minWidth: 0, height: 26, padding: '0 8px', borderRadius: 6, border: 0,
          background: remoteNav.open ? T.bg2 : 'transparent', color: remoteNav.open ? T.label : T.muted,
          cursor: 'pointer', fontSize: 12,
        },
      }, remoteGlyph(), h('span', { className: 'dpr-foot-label' }, tr('远程', 'Remote')))
    }

    /** The drawer: hosts → sessions → transcript + composer, beside the sidebar. */
    function RemoteDrawer() {
      const [, bump] = React.useState(0)
      React.useEffect(() => remoteNav.subscribe(() => bump((n) => n + 1)), [])
      const [hosts, setHosts] = React.useState([])
      const [sessions, setSessions] = React.useState({ rows: [], error: '', loading: false })
      const [transcript, setTranscript] = React.useState({ title: '', cwd: '', messages: [], error: '', loading: false })
      const [draft, setDraft] = React.useState('')
      const [sending, setSending] = React.useState(false)
      const [note, setNote] = React.useState('')
      const open = remoteNav.open

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => { if (event.key === 'Escape') remoteNav.set({ open: false }) }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [open])

      React.useEffect(() => {
        if (!open) return
        void (async () => {
          try {
            const data = await api('GET', PREFIX + '/hosts')
            const list = (data.hosts || []).filter((host) => host.runtime && host.runtime.state === 'ready')
            setHosts(list)
            const pick = list.some((host) => host.id === remoteNav.hostId) ? remoteNav.hostId : (list[0] === undefined ? '' : list[0].id)
            if (pick !== remoteNav.hostId) remoteNav.set({ hostId: pick })
          } catch (err) { setNote(String(err.message || err)) }
        })()
      }, [open])

      React.useEffect(() => {
        if (!open || remoteNav.hostId === '') return
        void (async () => {
          setSessions((prev) => ({ ...prev, loading: true, error: '' }))
          try {
            const data = await api('GET', PREFIX + '/sessions?id=' + encodeURIComponent(remoteNav.hostId) + '&limit=100')
            setSessions({ rows: data.rows || [], error: data.error || '', loading: false })
          } catch (err) { setSessions({ rows: [], error: String(err.message || err), loading: false }) }
        })()
      }, [open, remoteNav.hostId])

      const loadTranscript = React.useCallback(async () => {
        if (!open || remoteNav.hostId === '' || remoteNav.sessionId === '') return
        try {
          const data = await api('GET', PREFIX + '/transcript?id=' + encodeURIComponent(remoteNav.hostId)
            + '&session=' + encodeURIComponent(remoteNav.sessionId) + '&limit=200')
          setTranscript({ title: data.title || '', cwd: data.cwd || '', messages: data.messages || [], error: data.error || '', loading: false })
        } catch (err) {
          setTranscript({ title: '', cwd: '', messages: [], error: String(err.message || err), loading: false })
        }
      }, [open, remoteNav.hostId, remoteNav.sessionId])

      React.useEffect(() => { void loadTranscript() }, [loadTranscript])
      React.useEffect(() => {
        if (!open || remoteNav.sessionId === '' || typeof EventSource !== 'function') return undefined
        const source = new EventSource(watchUrl(remoteNav.hostId, remoteNav.sessionId))
        const onMessage = (event) => {
          let message
          try { message = JSON.parse(event.data) } catch { return }
          setTranscript((prev) => (prev.messages.some((item) => item.seq === message.seq)
            ? prev
            : { ...prev, messages: [...prev.messages, message] }))
        }
        source.addEventListener('message', onMessage)
        // Safety net: the stream needs a Host that serves /watch; a slow poll keeps older
        // hosts (and a dropped stream) usable.
        const timer = setInterval(() => { void loadTranscript() }, 6000)
        return () => { source.removeEventListener('message', onMessage); source.close(); clearInterval(timer) }
      }, [open, remoteNav.hostId, remoteNav.sessionId, loadTranscript])

      if (!open) return null

      const send = async () => {
        const text = draft.trim()
        if (text === '' || remoteNav.sessionId === '' || sending) return
        setSending(true)
        setNote('')
        try {
          const res = await fetch(promptUrl(remoteNav.hostId, remoteNav.sessionId), {
            method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ text }),
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(String(data.error || ('HTTP ' + res.status)))
          setDraft('')
          setNote(tr('已发送，远端执行中…', 'sent; the host is running'))
          await loadTranscript()
        } catch (err) { setNote(String(err.message || err)) } finally { setSending(false) }
      }

      return h('div', { className: 'dpr-drawer-layer' },
        h('div', { className: 'dpr-drawer-backdrop', onClick: () => remoteNav.set({ open: false }) }),
        h('aside', { className: 'dpr-drawer', role: 'dialog', 'aria-label': tr('远程会话', 'Remote sessions') },
          h('div', { style: { ...S.row, justifyContent: 'space-between', padding: '10px 12px', borderBottom: '1px solid ' + T.border } },
            h('div', { style: { ...S.row } }, remoteGlyph(), h('strong', null, tr('远程会话', 'Remote sessions'))),
            h('button', { type: 'button', style: S.btnSm, onClick: () => remoteNav.set({ open: false }) }, tr('关闭', 'close'))),
          h('div', { style: { ...S.row, gap: 8, padding: '8px 12px' } },
            hosts.length === 0
              ? h('span', { style: S.muted }, tr('还没有已连接的远程主机。', 'No connected host.'))
              : h('select', {
                style: { ...S.input, width: 'auto', minWidth: 180 },
                value: remoteNav.hostId,
                onChange: (event) => remoteNav.set({ hostId: event.target.value, sessionId: '' }),
              }, hosts.map((host) => h('option', { key: host.id, value: host.id }, host.name || host.host))),
            h('span', { style: S.muted }, String(sessions.rows.length) + tr(' 个会话', ' sessions'))),
          h('div', { style: { ...S.col, gap: 4, padding: '0 12px', maxHeight: 160, overflow: 'auto' } },
            sessions.error ? h('div', { style: { color: T.warn, fontSize: 12 } }, sessions.error) : null,
            sessions.rows.length === 0 && !sessions.loading ? h('div', { style: S.muted }, tr('这台主机上还没有会话。', 'No session on this host yet.')) : null,
            sessions.rows.map((row) => h('div', {
              key: row.id,
              style: { ...S.rowItem, cursor: 'pointer', borderColor: row.id === remoteNav.sessionId ? T.borderStrong : T.border },
              onClick: () => remoteNav.set({ sessionId: row.id }),
            },
            h('div', { style: S.row },
              h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.title || row.id),
              h('span', { style: { ...S.muted, marginLeft: 'auto', fontSize: 11 } }, relTime(row.updatedAt))),
            h('div', { style: { ...S.muted, fontSize: 11, fontFamily: T.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.cwd || row.id)))),
          h('div', { style: { ...S.col, gap: 6, flex: '1 1 auto', minHeight: 0, padding: '8px 12px', overflow: 'auto' } },
            remoteNav.sessionId === ''
              ? h('div', { style: S.muted }, tr('选一个会话。', 'Pick a session.'))
              : h('div', { style: { ...S.col, gap: 0 } },
                transcript.error ? h('div', { style: { color: T.warn, fontSize: 12 } }, transcript.error) : null,
                transcript.messages.map((message, index) => transcriptMessage(message, index)))),
          h('div', { style: { ...S.col, gap: 6, padding: '8px 12px' } },
            h('div', { style: { ...S.row, gap: 8, alignItems: 'flex-end' } },
              h('textarea', {
                value: draft, rows: 2,
                placeholder: tr('发消息（远端执行）…', 'Message the host…'),
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() } },
                style: { ...S.input, resize: 'vertical', minHeight: 38, fontFamily: 'inherit' },
              }),
              h('button', {
                type: 'button',
                style: { ...S.btnPrimary, flex: '0 0 auto', whiteSpace: 'nowrap', opacity: sending || draft.trim() === '' ? 0.55 : 1 },
                disabled: sending || draft.trim() === '',
                onClick: () => { void send() },
              }, sending ? tr('发送中…', 'sending…') : tr('发送', 'Send'))),
            note === '' ? null : h('div', { style: { ...S.muted, fontSize: 11.5 } }, note))))
    }

    // ── the conversation-area view ───────────────────────────────────────────
    /**
     * A native "远端" tab in the conversation area: pick a connected host, pick one of its
     * sessions, read and write it with local components. Execution stays on the host.
     */
    function RemoteView() {
      const [hosts, setHosts] = React.useState([])
      const [hostId, setHostId] = React.useState('')
      const [sessions, setSessions] = React.useState({ rows: [], error: '', loading: false })
      const [sessionId, setSessionId] = React.useState('')
      const [transcript, setTranscript] = React.useState({ title: '', cwd: '', messages: [], loading: false, error: '' })
      const [draft, setDraft] = React.useState('')
      const [sending, setSending] = React.useState(false)
      const [note, setNote] = React.useState('')

      const connectedHosts = hosts.filter((host) => host && host.runtime && host.runtime.state === 'ready')
      const current = hosts.find((host) => host.id === hostId) || connectedHosts[0] || null

      const loadHosts = React.useCallback(async () => {
        try {
          const data = await api('GET', PREFIX + '/hosts')
          const list = data.hosts || []
          setHosts(list)
          setHostId((prev) => {
            if (prev !== '' && list.some((host) => host.id === prev)) return prev
            const ready = list.find((host) => host.runtime && host.runtime.state === 'ready')
            return ready === undefined ? '' : ready.id
          })
        } catch (err) {
          setNote(String(err.message || err))
        }
      }, [])

      const loadSessions = React.useCallback(async (id) => {
        if (!id) { setSessions({ rows: [], error: '', loading: false }); return }
        setSessions((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const data = await api('GET', PREFIX + '/sessions?id=' + encodeURIComponent(id) + '&limit=100')
          setSessions({ rows: data.rows || [], error: data.error || '', loading: false })
        } catch (err) {
          setSessions({ rows: [], error: String(err.message || err), loading: false })
        }
      }, [])

      const loadTranscript = React.useCallback(async (id, session) => {
        if (!id || !session) return
        setTranscript((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const data = await api('GET', PREFIX + '/transcript?id=' + encodeURIComponent(id)
            + '&session=' + encodeURIComponent(session) + '&limit=200')
          setTranscript({
            title: data.title || '',
            cwd: data.cwd || '',
            messages: data.messages || [],
            loading: false,
            error: data.error || '',
          })
        } catch (err) {
          setTranscript({ title: '', cwd: '', messages: [], loading: false, error: String(err.message || err) })
        }
      }, [])

      React.useEffect(() => { void loadHosts() }, [loadHosts])
      React.useEffect(() => {
        void loadSessions(current === null ? '' : current.id)
        setSessionId('')
        setTranscript({ title: '', cwd: '', messages: [], loading: false, error: '' })
      }, [current === null ? '' : current.id, loadSessions])
      React.useEffect(() => {
        void loadTranscript(current === null ? '' : current.id, sessionId)
      }, [current === null ? '' : current.id, sessionId, loadTranscript])

      // Poll while a session is open: the agent runs on the host, so its events arrive
      // without any local echo.
      React.useEffect(() => {
        if (sessionId === '' || current === null || typeof EventSource !== 'function') return undefined
        const source = new EventSource(watchUrl(current.id, sessionId))
        const onMessage = (event) => {
          let message
          try { message = JSON.parse(event.data) } catch { return }
          setTranscript((prev) => (prev.messages.some((item) => item.seq === message.seq)
            ? prev
            : { ...prev, messages: [...prev.messages, message] }))
        }
        source.addEventListener('message', onMessage)
        const timer = setInterval(() => { void loadTranscript(current.id, sessionId) }, 6000)
        return () => { source.removeEventListener('message', onMessage); source.close(); clearInterval(timer) }
      }, [sessionId, current === null ? '' : current.id, loadTranscript])

      const send = async () => {
        const text = draft.trim()
        if (text === '' || sessionId === '' || current === null || sending) return
        setSending(true)
        setNote('')
        try {
          const res = await fetch(promptUrl(current.id, sessionId), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ text }),
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(String(data.error || ('HTTP ' + res.status)))
          setDraft('')
          setNote(tr('已发送，远端执行中…', 'sent; the host is running'))
          await loadTranscript(current.id, sessionId)
        } catch (err) {
          setNote(String(err.message || err))
        } finally {
          setSending(false)
        }
      }

      const hostPicker = connectedHosts.length === 0
        ? h('div', { style: S.muted }, tr('还没有已连接的远程主机：到「设置 → 远程主机」连接一台。', 'No connected host yet: connect one in Settings → Remote hosts.'))
        : h('div', { style: { ...S.row, flexWrap: 'wrap', gap: 8 } },
          h('select', {
            style: { ...S.input, width: 'auto', minWidth: 200 },
            value: current === null ? '' : current.id,
            onChange: (event) => setHostId(event.target.value),
          }, connectedHosts.map((host) => h('option', { key: host.id, value: host.id }, host.name || host.host))),
          h('button', { type: 'button', style: S.btnSm, onClick: () => { void loadHosts(); void loadSessions(current === null ? '' : current.id) } }, tr('刷新', 'Refresh')),
          current === null || current.runtime === undefined || current.runtime.origin === undefined
            ? null
            : h('span', { style: S.muted }, current.runtime.origin))

      const sessionList = h('div', { style: { ...S.col, gap: 4, maxHeight: 200, overflow: 'auto' } },
        sessions.loading && sessions.rows.length === 0 ? h('div', { style: S.muted }, tr('读取会话…', 'reading sessions…')) : null,
        sessions.error ? h('div', { style: { color: T.warn, fontSize: 12 } }, sessions.error) : null,
        sessions.rows.length === 0 && !sessions.loading && !sessions.error
          ? h('div', { style: S.muted }, tr('这台主机上还没有会话。', 'No session on this host yet.'))
          : sessions.rows.map((row) => h('div', {
            key: row.id,
            style: { ...S.rowItem, cursor: 'pointer', borderColor: row.id === sessionId ? T.borderStrong : T.border, background: row.id === sessionId ? T.bg2 : 'transparent' },
            onClick: () => setSessionId(row.id),
          },
          h('div', { style: { ...S.row } },
            h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.title || row.id),
            row.running ? h('span', { style: S.badge(T.ok) }, tr('运行中', 'running')) : null,
            h('span', { style: { ...S.muted, marginLeft: 'auto', fontSize: 11.5 } }, relTime(row.updatedAt))),
          h('div', { style: { ...S.muted, fontSize: 11, fontFamily: T.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.cwd || row.id))))

      const body = sessionId === ''
        ? h('div', { style: { ...S.card, color: T.muted } }, tr('选一个会话，在本地界面里直接读、直接发消息。', 'Pick a session to read it and send messages from here.'))
        : h('div', { style: { ...S.col, gap: 8, minHeight: 0 } },
          h('div', { style: { ...S.row, justifyContent: 'space-between' } },
            h('div', { style: { ...S.col, gap: 2, minWidth: 0 } },
              h('strong', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, transcript.title || sessionId),
              h('span', { style: { ...S.muted, fontSize: 11, fontFamily: T.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, transcript.cwd)),
            h('span', { style: S.muted }, transcript.messages.length + tr(' 条', ' msgs'))),
          transcript.error ? h('div', { style: { color: T.warn, fontSize: 12 } }, transcript.error) : null,
          h('div', { style: { ...S.col, gap: 0, flex: '1 1 auto', minHeight: 240, maxHeight: '52vh', overflow: 'auto', paddingRight: 4 } },
            transcript.loading && transcript.messages.length === 0 ? h('div', { style: S.muted }, tr('读取远端会话…', 'reading the remote session…')) : null,
            transcript.messages.map((message, index) => transcriptMessage(message, index))),
          h('div', { style: { ...S.row, gap: 8, alignItems: 'flex-end', borderTop: '1px solid ' + T.border, paddingTop: 8 } },
            h('textarea', {
              value: draft,
              rows: 2,
              placeholder: tr('给这台机器上的会话发消息（远端执行）…', 'Message this remote session (runs on that host)…'),
              onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() }
              },
              style: { ...S.input, resize: 'vertical', minHeight: 40, fontFamily: 'inherit', lineHeight: 1.5 },
            }),
            h('button', {
              type: 'button',
              style: { ...S.btnPrimary, opacity: sending || draft.trim() === '' ? 0.55 : 1, flex: '0 0 auto', whiteSpace: 'nowrap' },
              disabled: sending || draft.trim() === '',
              onClick: () => { void send() },
            }, sending ? tr('发送中…', 'sending…') : tr('发送', 'Send'))),
          note === '' ? null : h('div', { style: { ...S.muted, fontSize: 11.5 } }, note))

      return h('div', { style: { ...S.wrap, gap: 12, padding: '4px 2px', alignItems: 'flex-start' } },
        h('div', { style: { ...S.col, gap: 10, flex: '1 1 300px', minWidth: 0 } },
          h('div', { style: S.card }, h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 8 } },
            h('strong', null, tr('远程主机', 'Remote host')),
            h('span', { style: S.muted }, String(connectedHosts.length) + tr(' 台已连接', ' connected'))),
          hostPicker),
          h('div', { style: S.card },
            h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 6 } },
              h('strong', null, tr('会话', 'Sessions')),
              h('button', { type: 'button', style: S.btnSm, onClick: () => { void loadSessions(current === null ? '' : current.id) } }, tr('刷新', 'Refresh'))),
            sessionList)),
        h('div', { style: { ...S.col, gap: 8, flex: '2 1 460px', minWidth: 0 } }, body))
    }


    // ── remote workspaces (SSH only) ─────────────────────────────────────────
    /**
     * Settings page: turn a remote directory into a local workspace.
     *
     * The workspace is a local mirror directory whose metadata names the host and remote
     * path; the rw_* tools resolve a session's cwd back through it, so the remote files are
     * reachable from a session while the local tools keep seeing the (empty) mirror.
     */
    function RemoteWorkspacesPage() {
      const [rows, setRows] = React.useState([])
      const [hosts, setHosts] = React.useState([])
      const [hostId, setHostId] = React.useState('')
      const [remotePath, setRemotePath] = React.useState('')
      const [title, setTitle] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')

      const load = React.useCallback(async () => {
        try {
          const [workspaces, hostList] = await Promise.all([api('GET', PREFIX + '/workspaces'), api('GET', PREFIX + '/hosts')])
          setRows(workspaces.rows || [])
          const list = hostList.hosts || []
          setHosts(list)
          setHostId((prev) => (prev !== '' && list.some((host) => host.id === prev) ? prev : (list[0] === undefined ? '' : list[0].id)))
        } catch (err) { setError(String(err.message || err)) }
      }, [])
      React.useEffect(() => { void load() }, [load])

      const current = hosts.find((host) => host.id === hostId) || null

      const create = async () => {
        const path = remotePath.trim()
        if (current === null || path === '' || busy !== '') return
        setBusy('create')
        setError('')
        setNotice('')
        try {
          const res = await fetch(apiPath(PREFIX + '/workspace'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({
              host: current.host,
              port: current.port,
              username: current.username || '',
              remotePath: path,
              title: title.trim() || (current.name + ' · ' + path),
            }),
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(String(data.error || ('HTTP ' + res.status)))
          setNotice(tr('已创建：', 'created: ') + data.dir)
          setRemotePath('')
          setTitle('')
          await load()
        } catch (err) { setError(String(err.message || err)) } finally { setBusy('') }
      }

      const remove = async (dir) => {
        if (busy !== '') return
        setBusy(dir)
        setError('')
        try {
          const res = await fetch(apiPath(PREFIX + '/workspace'), {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ dir }),
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(String(data.error || ('HTTP ' + res.status)))
          await load()
        } catch (err) { setError(String(err.message || err)) } finally { setBusy('') }
      }

      const hostSelect = hosts.length === 0
        ? h('span', { style: S.muted }, tr('先在上面添加一台主机。', 'Add a host first.'))
        : h('select', {
          style: { ...S.input, width: 'auto', minWidth: 200 },
          value: hostId,
          onChange: (event) => setHostId(event.target.value),
        }, hosts.map((host) => h('option', { key: host.id, value: host.id }, (host.name || host.host) + ' · ' + host.host)))

      const form = h('div', { style: S.card },
        h('strong', { style: { display: 'block', marginBottom: 4 } }, tr('新建远程工作区', 'New remote workspace')),
        h('p', { style: { ...S.muted, margin: '0 0 10px' } },
          tr('选一台主机和它的目录：本地会建一个同名占位目录并注册成工作区。文件由 rw_* 工具直接读写远端，不做镜像，也没有 IDE。',
            'Pick a host and one of its directories: a placeholder directory here is registered as a workspace. The rw_* tools read and write the host directly — no mirroring, no IDE.')),
        h('div', { style: { ...S.row, gap: 8, flexWrap: 'wrap' } },
          hostSelect,
          h('input', {
            style: { ...S.input, flex: '2 1 260px' },
            placeholder: tr('远端目录，例如 /home/orion/project', 'remote directory, e.g. /home/orion/project'),
            value: remotePath,
            onChange: (event) => setRemotePath(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void create() } },
          }),
          h('input', {
            style: { ...S.input, flex: '1 1 160px' },
            placeholder: tr('工作区名称（可选）', 'workspace title (optional)'),
            value: title,
            onChange: (event) => setTitle(event.target.value),
          }),
          h('button', {
            type: 'button',
            style: { ...S.btnPrimary, flex: '0 0 auto', whiteSpace: 'nowrap', opacity: busy === 'create' || remotePath.trim() === '' ? 0.55 : 1 },
            disabled: busy === 'create' || remotePath.trim() === '',
            onClick: () => { void create() },
          }, busy === 'create' ? tr('创建中…', 'creating…') : tr('创建工作区', 'Create'))),
        error === '' ? null : h('div', { style: { color: T.warn, fontSize: 12, marginTop: 8 } }, error),
        notice === '' ? null : h('div', { style: { color: T.ok, fontSize: 12, marginTop: 8 } }, notice))

      const rowCards = rows.map((row) => h('div', { key: row.dir, style: S.rowItem },
        h('div', { style: { ...S.col, gap: 2, minWidth: 0, flex: '1 1 auto' } },
          h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.title || row.remotePath),
          h('span', { style: { ...S.muted, fontSize: 11.5, fontFamily: T.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            (row.username ? row.username + '@' : '') + row.host + ':' + String(row.port) + row.remotePath),
          h('span', { style: { ...S.muted, fontSize: 11, fontFamily: T.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.dir)),
        h('button', {
          type: 'button',
          style: { ...S.btnSm, flex: '0 0 auto' },
          disabled: busy === row.dir,
          onClick: () => { void remove(row.dir) },
        }, busy === row.dir ? tr('删除中…', 'removing…') : tr('删除', 'Remove'))))

      const list = h('div', { style: S.card },
        h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 8 } },
          h('strong', null, tr('已有远程工作区', 'Remote workspaces')),
          h('button', { type: 'button', style: S.btnSm, onClick: () => { void load() } }, tr('刷新', 'Refresh'))),
        rows.length === 0
          ? h('div', { style: S.muted }, tr('还没有。', 'None yet.'))
          : h('div', { style: { ...S.col, gap: 6 } }, rowCards))

      const help = h('div', { style: S.card },
        h('strong', null, tr('怎么用', 'How it works')),
        h('ol', { style: { ...S.muted, paddingLeft: 18, margin: '8px 0 0', lineHeight: 1.7 } },
          h('li', null, tr('创建工作区后，侧栏会出现同名工作区。', 'The workspace shows up in the sidebar.')),
          h('li', null, tr('在该工作区开会话，模型会看到「远程工作区」提示。', 'Open a session there; the model gets the remote-workspace prompt.')),
          h('li', null, tr('用 rw_exec / rw_read_file / rw_write_file / rw_edit / rw_list_dir / rw_search 直接操作远端。', 'It uses rw_exec / rw_read_file / rw_write_file / rw_edit / rw_list_dir / rw_search against the host.')),
          h('li', null, tr('本机 read/write/bash 只看到空占位目录，不会误改远端。', 'Local read/write/bash only see the empty placeholder.'))))

      const left = h('div', { style: { ...S.col, gap: 10, flex: '1 1 380px', minWidth: 0 } }, form, list)
      const right = h('div', { style: { ...S.col, gap: 10, flex: '1 1 320px', minWidth: 0 } }, help)
      return h('div', { style: { ...S.wrap, gap: 12, alignItems: 'flex-start' } }, left, right)
    }

    // ── the page ────────────────────────────────────────────────────────────
    function RemoteHostsPage() {
      const [hosts, setHosts] = React.useState([])
      const [selected, setSelected] = React.useState('')
      const [editing, setEditing] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [tab, setTab] = React.useState('overview')
      const [sessions, setSessions] = React.useState({ rows: [], error: '', at: 0 })
      const [ports, setPorts] = React.useState({ rows: [], error: '' })
      const [forwards, setForwards] = React.useState([])
      const [logs, setLogs] = React.useState({ lines: [], path: '' })
      const [frameKey, setFrameKey] = React.useState(0)
      // A remote session's transcript, rendered with LOCAL components (no iframe):
      // this is the native view of a remote conversation.
      const [transcript, setTranscript] = React.useState({ sessionId: '', title: '', cwd: '', messages: [], error: '', loading: false })
      const [draft, setDraft] = React.useState('')
      const [sending, setSending] = React.useState(false)
      // Hosts the machine already trusts: every concrete alias in ~/.ssh/config, with the
      // values OpenSSH resolves (user / host name / port / key / jump host).
      const [system, setSystem] = React.useState({ loaded: false, aliases: [], managed: [], error: '' })

      const current = hosts.find((item) => item.id === selected) || null
      const runtime = current && current.runtime ? current.runtime : { state: 'idle' }
      const connected = runtime.state === 'ready'

      const refreshHosts = React.useCallback(async () => {
        try {
          const data = await api('GET', PREFIX + '/hosts')
          setHosts(data.hosts || [])
          setHosts((list) => {
            if (!selected && list.length === 1) setSelected(list[0].id)
            return list
          })
          return data.hosts || []
        } catch (err) {
          setError(String(err.message || err))
          return []
        }
      }, [selected])

      const refreshForwards = React.useCallback(async () => {
        try {
          const data = await api('GET', PREFIX + '/forwards')
          setForwards(data.forwards || [])
        } catch { /* the panel keeps its last list */ }
      }, [])

      const refreshSystemHosts = React.useCallback(async () => {
        try {
          const data = await api('GET', PREFIX + '/ssh-config')
          setSystem({ loaded: true, aliases: data.aliases || [], managed: data.managed || [], error: '' })
        } catch (err) {
          setSystem({ loaded: true, aliases: [], managed: [], error: String(err.message || err) })
        }
      }, [])

      React.useEffect(() => { refreshHosts(); refreshForwards(); refreshSystemHosts() }, [refreshHosts, refreshForwards, refreshSystemHosts])

      // A connect runs in the background: without polling, the badge kept saying
      // "安装运行时" (or a stale percentage) long after the host was ready.
      const busyPhase = hosts.some((host) => host && host.runtime
        && ['connecting', 'probing', 'installing', 'starting'].includes(host.runtime.state))
      React.useEffect(() => {
        if (!busyPhase) return undefined
        const timer = setInterval(() => { void refreshHosts() }, 2000)
        return () => clearInterval(timer)
      }, [busyPhase, refreshHosts])

      const refreshSessions = React.useCallback(async () => {
        if (!selected) return
        try {
          const data = await api('GET', PREFIX + '/sessions?id=' + encodeURIComponent(selected) + '&limit=100')
          setSessions({ rows: data.rows || [], error: data.error || '', at: Date.now() })
        } catch (err) {
          setSessions({ rows: [], error: String(err.message || err), at: Date.now() })
        }
      }, [selected])

      const refreshPorts = React.useCallback(async () => {
        if (!selected) return
        try {
          const data = await api('GET', PREFIX + '/ports?id=' + encodeURIComponent(selected))
          setPorts({ rows: data.rows || [], error: data.error || '' })
        } catch (err) {
          setPorts({ rows: [], error: String(err.message || err) })
        }
      }, [selected])

      const loadLogs = React.useCallback(async () => {
        if (!selected) return
        try {
          const data = await api('GET', PREFIX + '/logs?id=' + encodeURIComponent(selected) + '&lines=200')
          setLogs({ lines: data.lines || [], path: data.path || '' })
        } catch (err) {
          setLogs({ lines: [String(err.message || err)], path: '' })
        }
      }, [selected])

      // Refresh the active tab on a timer, but only while it is visible and the
      // host is connected: a disconnected host must not generate traffic.
      React.useEffect(() => {
        if (!connected) return undefined
        if (tab === 'sessions') { refreshSessions(); const id = setInterval(refreshSessions, 5000); return () => clearInterval(id) }
        if (tab === 'ports') { refreshPorts(); const id = setInterval(refreshPorts, 10000); return () => clearInterval(id) }
        if (tab === 'forwards') { const id = setInterval(refreshForwards, 10000); return () => clearInterval(id) }
        if (tab === 'logs') { loadLogs(); const id = setInterval(loadLogs, 8000); return () => clearInterval(id) }
        return undefined
      }, [tab, connected, refreshSessions, refreshPorts, refreshForwards, loadLogs])

      const openTranscript = React.useCallback(async (sessionId) => {
        if (!selected || !sessionId) return
        setTranscript((prev) => ({ ...prev, sessionId, loading: true, error: '' }))
        try {
          const data = await api('GET', PREFIX + '/transcript?id=' + encodeURIComponent(selected)
            + '&session=' + encodeURIComponent(sessionId) + '&limit=200')
          setTranscript({
            sessionId,
            title: data.title || '',
            cwd: data.cwd || '',
            messages: data.messages || [],
            error: data.error || '',
            loading: false,
          })
        } catch (err) {
          setTranscript({ sessionId, title: '', cwd: '', messages: [], error: String(err.message || err), loading: false })
        }
      }, [selected])

      /** Send the draft to the remote session, then poll until its reply settles. */
      const sendPrompt = React.useCallback(async () => {
        const text = draft.trim()
        const sessionId = transcript.sessionId
        if (text === '' || sessionId === '' || sending) return
        setSending(true)
        setTranscript((prev) => ({ ...prev, error: '' }))
        try {
          const res = await fetch(promptUrl(selected, sessionId), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ text }),
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(String(data.error || ('HTTP ' + res.status)))
          setDraft('')
          // The agent runs on the remote host; its turn appends events to the log.
          for (let i = 0; i < 30; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 2000))
            await openTranscript(sessionId)
          }
        } catch (err) {
          setTranscript((prev) => ({ ...prev, error: String(err.message || err) }))
        } finally {
          setSending(false)
        }
      }, [draft, sending, selected, transcript.sessionId, openTranscript])

      const run = async (label, fn) => {
        setBusy(label); setError(''); setNotice('')
        try { await fn() } catch (err) { setError(String(err.message || err)) } finally { setBusy('') }
      }

      const connect = (id) => run('connect', async () => {
        const data = await api('POST', PREFIX + '/connect', { id })
        await refreshHosts()
        setSelected(id)
        setTab('sessions')
        setNotice(tr('已连接：', 'connected: ') + (data.runtime && data.runtime.state))
      })

      const disconnect = (id, stop) => run('disconnect', async () => {
        await api('POST', PREFIX + '/disconnect', { id, stopRuntime: !!stop })
        await refreshHosts()
      })

      const save = (value) => run('save', async () => {
        await api('POST', PREFIX + '/hosts', { action: value.id ? 'update' : 'add', host: value })
        setEditing(null)
        await refreshHosts()
        await refreshSystemHosts()
      })

      // Add one alias from ~/.ssh/config as a host that keeps resolving through OpenSSH:
      // editing the config later (port, key, jump host) applies without re-importing.
      const importAlias = (entry) => run('import', async () => {
        await api('POST', PREFIX + '/hosts', {
          action: 'add',
          host: {
            name: entry.alias,
            host: entry.alias,
            useSshConfig: true,
            sshConfigName: entry.alias,
            username: entry.user || '',
            port: entry.port || 22,
            backend: 'native',
            hostKeyMode: 'accept-new',
          },
        })
        const rows = await refreshHosts()
        await refreshSystemHosts()
        const created = (rows || []).find((item) => item && item.useSshConfig && (item.sshConfigName === entry.alias || item.name === entry.alias))
        if (created) { setSelected(created.id); setTab('overview') }
        setNotice(tr('已添加系统主机：', 'added system host: ') + entry.alias)
      })

      const removeHost = (id) => run('delete', async () => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tr('删除这台主机？远端已安装的运行时不会被删除。', 'Delete this host? The remote runtime stays installed.'))) return
        await api('POST', PREFIX + '/hosts', { action: 'delete', id })
        setSelected('')
        await refreshHosts()
        await refreshSystemHosts()
      })

      const uninstall = (id) => run('uninstall', async () => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tr('删除远端 ~/.dsh/profiles/dsh-remote 与插件状态？', 'Remove the remote ~/.dsh/profiles/dsh-remote and plugin state?'))) return
        await api('POST', PREFIX + '/uninstall', { id })
        await refreshHosts()
      })

      const addForward = (port) => run('forward', async () => {
        await api('POST', PREFIX + '/forwards', { action: 'add', hostId: selected, remotePort: port })
        await api('POST', PREFIX + '/forwards', { action: 'start', id: (await api('GET', PREFIX + '/forwards')).forwards.slice(-1)[0].id })
        await refreshForwards()
      })

      const openForward = (id, on) => run('forward', async () => {
        await api('POST', PREFIX + '/forwards', { action: on ? 'start' : 'stop', id })
        await refreshForwards()
      })

      // One row per alias in ~/.ssh/config: the machine already trusts these, so importing
      // is a single click instead of retyping host / user / port / key.
      const systemPanel = h('div', { style: S.card },
          h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 6 } },
            h('strong', null, tr('系统主机（~/.ssh/config）', 'System hosts (~/.ssh/config)')),
            h('button', { type: 'button', style: S.btnSm, onClick: () => refreshSystemHosts() }, tr('重新读取', 'Reload'))),
          sshHint(tr(
            '这些是本机 OpenSSH 已配置、可以直接登录的主机。添加后走别名解析：以后改 config（端口、私钥、跳板机）会立即生效，不用重新导入。',
            'These are hosts your OpenSSH config already trusts. An imported host keeps resolving through the alias, so later config edits (port, key, jump host) apply without re-importing.')),
          system.error ? h('div', { style: { color: T.danger, fontSize: 12, marginTop: 6 } }, system.error) : null,
          !system.loaded ? h('div', { style: { ...S.muted, marginTop: 6 } }, tr('读取中…', 'loading…')) : null,
          system.loaded && !system.error && system.aliases.length === 0
            ? h('div', { style: { ...S.muted, marginTop: 6 } }, tr('~/.ssh/config 里还没有可以导入的具体主机（只有通配符条目时不会列出）。', 'No concrete host in ~/.ssh/config yet (wildcard-only entries are skipped).'))
            : null,
          h('div', { style: { ...S.list, marginTop: 8 } },
            // `Host 久平科技 - jpsz-1` is a pattern LIST: the lone dash is a pattern too, and
            // listing it would offer a host nobody can add. Skip punctuation-only aliases.
            (system.aliases || []).filter((entry) => !/^[\s\-–—_.:]+$/.test(entry.alias)).map((entry) => {
              const added = (system.managed || []).includes(entry.alias)
              const detail = [
                entry.user ? entry.user + '@' : '',
                entry.hostName || entry.alias,
                entry.port && entry.port !== 22 ? ':' + entry.port : '',
              ].join('')
              return h('div', { key: entry.alias, style: { ...S.rowItem, cursor: 'default' } },
                h('div', { style: { ...S.row, justifyContent: 'space-between', gap: 8 } },
                  h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.alias),
                  added
                    ? h('span', { style: S.badge(T.muted) }, tr('已添加', 'added'))
                    : h('button', { type: 'button', style: S.btnSm, disabled: !!busy, onClick: () => importAlias(entry) }, tr('+ 添加', '+ Add'))),
                h('div', { style: { ...S.muted, fontSize: 11.5 } }, detail),
                entry.identityFile ? h('div', { style: { ...S.muted, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, tr('私钥 ', 'key ') + entry.identityFile) : null,
                entry.proxyJump ? h('div', { style: { ...S.muted, fontSize: 11 } }, 'ProxyJump ' + entry.proxyJump) : null)
            })))

      const hostList = h('div', { style: { ...S.col, ...S.host } },
        h('div', { style: { ...S.row, justifyContent: 'space-between' } },
          h('strong', null, tr('远程主机', 'Remote hosts')),
          h('button', { type: 'button', style: S.btnSm, onClick: () => setEditing({ ...EMPTY_HOST }) }, tr('+ 添加', '+ Add'))),
        editing ? h(HostForm, {
          value: editing,
          busy: busy === 'save',
          onChange: setEditing,
          onCancel: () => setEditing(null),
          onSubmit: () => save(editing),
        }) : null,
        h('div', { style: S.list },
          hosts.length === 0 ? h('div', { style: S.muted }, tr('还没有主机。点「+ 添加」填 host / user / 密码或私钥。', 'No hosts yet. Use + Add and fill host / user / password or key.')) : null,
          hosts.map((host) => h('div', {
            key: host.id,
            style: { ...S.rowItem, borderColor: host.id === selected ? T.borderStrong : T.border, background: host.id === selected ? T.bg2 : 'transparent' },
            onClick: () => { setSelected(host.id); setTab('overview'); setError('') },
          },
            h('div', { style: S.row },
              h('span', { style: S.dot(stateColor(host.runtime && host.runtime.state)) }),
              h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, host.name || host.host),
              h('span', { style: { ...S.badge(T.muted), marginLeft: 'auto' } }, stateText(host))),
            h('div', { style: { ...S.muted, fontSize: 11.5 } }, (host.username ? host.username + '@' : '') + host.host + ':' + host.port)))),
        systemPanel,
        error ? h('div', { style: { color: T.danger, fontSize: 12, whiteSpace: 'pre-wrap' } }, error) : null,
        notice ? h('div', { style: { color: T.ok, fontSize: 12 } }, notice) : null)

      if (!current) {
        return h('div', { style: S.wrap }, hostList,
          h('div', { style: { ...S.col, ...S.grow } },
            h('div', { style: S.card },
              h('div', { style: { fontWeight: 600, marginBottom: 6 } }, tr('选择或添加一台主机', 'Pick or add a host')),
              h('div', { style: S.muted }, tr(
                '第一次连接时，插件会把 DSH 运行时打包推到该主机的 ~/.dsh/profiles/dsh-remote，只监听远端 127.0.0.1，再经 SSH 隧道搬回本机。远端不需要联网，也不会被写入 PATH。',
                'On first connect, the DSH runtime is packed and pushed to ~/.dsh/profiles/dsh-remote on that host, bound to its loopback only, then carried back over SSH. The host needs no network and nothing lands on PATH.')))))
      }

      const detail = h('div', { style: { ...S.col, ...S.grow } },
        h('div', { style: { ...S.row, justifyContent: 'space-between', flexWrap: 'wrap' } },
          h('div', { style: { ...S.row, flexWrap: 'wrap' } },
            h('strong', null, current.name || current.host),
            h('span', { style: S.badge(stateColor(runtime.state)) }, stateLabel(runtime.state)),
            h('span', { style: S.muted }, (current.username ? current.username + '@' : '') + current.host + ':' + current.port)),
          h('div', { style: S.row },
            connected
              ? h('button', { type: 'button', style: S.btn, disabled: !!busy, onClick: () => disconnect(current.id, false) }, tr('断开', 'Disconnect'))
              : h('button', { type: 'button', style: S.btnPrimary, disabled: !!busy, onClick: () => connect(current.id) }, busy ? tr('连接中…', 'connecting…') : tr('连接', 'Connect')),
            connected ? h('button', { type: 'button', style: S.btnDanger, disabled: !!busy, onClick: () => disconnect(current.id, true) }, tr('断开并停止远端', 'Disconnect + stop')) : null,
            h('button', { type: 'button', style: S.btnSm, onClick: () => setEditing({ ...EMPTY_HOST, ...current, password: '' }) }, tr('编辑', 'Edit')),
            h('button', { type: 'button', style: S.btnSm, onClick: () => removeHost(current.id) }, tr('删除', 'Delete')))),
        runtime.state === 'error' && runtime.error ? h('div', { style: { ...S.card, borderColor: T.danger, color: T.danger, whiteSpace: 'pre-wrap', fontSize: 12 } }, runtime.error) : null,
        h('div', { style: S.tabs },
          [['overview', tr('概览', 'Overview')], ['sessions', tr('会话', 'Sessions')], ['ports', tr('端口', 'Ports')], ['forwards', tr('转发', 'Forwards')], ['logs', tr('日志', 'Logs')], ['ui', tr('远端界面', 'Remote UI')]]
            .map(([key, label]) => h('button', { key, type: 'button', style: S.tab(tab === key), onClick: () => setTab(key) }, label))),
        tab === 'overview' ? h('div', { style: S.card },
          h('div', { style: { display: 'grid', gridTemplateColumns: '140px 1fr', gap: '4px 10px', fontSize: 12.5 } },
            h('span', { style: S.muted }, tr('主机指纹', 'Host key')), h('span', null, current.hostKeyMode || 'accept-new'),
            h('span', { style: S.muted }, tr('远端系统', 'Remote OS')), h('span', null, (runtime.probe && (runtime.probe.os + ' ' + runtime.probe.arch)) || '—'),
            h('span', { style: S.muted }, 'node'), h('span', null, (runtime.probe && runtime.probe.nodeVersion) || '—'),
            h('span', { style: S.muted }, 'dsh'), h('span', null, (runtime.install && runtime.install.dshVersion) || '—'),
            h('span', { style: S.muted }, tr('运行时版本', 'Runtime')), h('span', null, (runtime.install && runtime.install.platform) || '—'),
            h('span', { style: S.muted }, tr('隧道端口', 'Tunnel port')), h('span', null, runtime.tunnelPort ? String(runtime.tunnelPort) : '—'),
            h('span', { style: S.muted }, tr('远端进程', 'Remote pid')), h('span', null, runtime.runtime ? String(runtime.runtime.pid || '—') : '—')),
          h('div', { style: { ...S.row, marginTop: 10 } },
            h('button', { type: 'button', style: { ...S.btnSm, ...(connected ? {} : { opacity: 0.45, cursor: 'not-allowed' }) }, disabled: !connected, onClick: () => { setFrameKey(frameKey + 1); setTab('ui') } }, tr('打开远端界面', 'Open remote UI')),
            h('button', { type: 'button', style: { ...S.btnSm, ...(connected ? {} : { opacity: 0.45, cursor: 'not-allowed' }) }, disabled: !connected, onClick: () => uninstall(current.id) }, tr('卸载远端运行时', 'Uninstall remote runtime'))))
          : null,
        tab === 'sessions' ? h('div', { style: S.card },
          h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 8 } },
            h('span', { style: S.muted }, connected ? tr('每 5 秒刷新', 'refreshes every 5s') : tr('连接后可用', 'available once connected')),
            h('button', { type: 'button', style: S.btnSm, disabled: !connected, onClick: refreshSessions }, tr('刷新', 'Refresh'))),
          sessions.error ? h('div', { style: { color: T.warn, fontSize: 12, marginBottom: 6 } }, sessions.error) : null,
          h('div', { style: S.list },
            (sessions.rows || []).length === 0
              ? h('div', { style: S.muted }, connected ? tr('远端还没有会话。在「远端界面」里新建一个。', 'No sessions on the host yet. Create one in the Remote UI tab.') : tr('先连接。', 'Connect first.'))
              : sessions.rows.map((row) => h('div', {
                key: row.id,
                style: { ...S.rowItem, borderColor: row.id === transcript.sessionId ? T.borderStrong : T.border },
                onClick: () => { openTranscript(row.id) },
              },
                h('div', { style: S.row },
                  h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.title || row.id),
                  row.running ? h('span', { style: S.badge(T.ok) }, tr('运行中', 'running')) : null,
                  h('span', { style: { ...S.muted, marginLeft: 'auto', fontSize: 11.5 } }, relTime(row.updatedAt))),
                h('div', { style: { ...S.muted, fontSize: 11.5, fontFamily: T.mono } }, row.cwd || row.id)))),
          transcript.sessionId === '' ? null : transcriptPanel(transcript, {
            onClose: () => setTranscript({ sessionId: '', title: '', cwd: '', messages: [], error: '', loading: false }),
            onSend: sendPrompt,
            draft,
            setDraft,
            sending,
          })) : null,
        tab === 'ports' ? h('div', { style: S.card },
          h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 8 } },
            h('span', { style: S.muted }, tr('远端正在监听的 TCP 端口', 'TCP ports the host listens on')),
            h('button', { type: 'button', style: S.btnSm, disabled: !connected, onClick: refreshPorts }, tr('刷新', 'Refresh'))),
          ports.error ? h('div', { style: { color: T.warn, fontSize: 12, marginBottom: 6 } }, ports.error) : null,
          h('div', { style: S.list },
            (ports.rows || []).length === 0
              ? h('div', { style: S.muted }, connected ? tr('没有发现监听端口。', 'No listening ports found.') : tr('先连接。', 'Connect first.'))
              : ports.rows.map((row) => h('div', { key: String(row.port), style: { ...S.rowItem, flexDirection: 'row', alignItems: 'center' } },
                h('span', { style: { fontFamily: T.mono, minWidth: 64 } }, ':' + row.port),
                h('span', { style: { ...S.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (row.process || '?') + (row.pid ? ' (pid ' + row.pid + ')' : '') + (row.host && row.host !== '*' ? ' ' + row.host : '')),
                h('button', { type: 'button', style: { ...S.btnSm, marginLeft: 'auto' }, onClick: () => addForward(row.port) }, tr('映射到本机', 'Map locally')))))) : null,
        tab === 'forwards' ? h('div', { style: S.card },
          h('div', { style: { ...S.muted, marginBottom: 8 } }, tr('本地监听 → 远端端口（ssh -L）', 'local listener → remote port (ssh -L)')),
          (forwards.filter((f) => f.hostId === current.id)).length === 0
            ? h('div', { style: S.muted }, tr('还没有转发。到「端口」页点一下「映射到本机」。', 'No forwards yet. Map one from the Ports tab.'))
            : forwards.filter((f) => f.hostId === current.id).map((fwd) => h('div', { key: fwd.id, style: { ...S.rowItem, flexDirection: 'row', alignItems: 'center' } },
              h('span', { style: S.mono }, '127.0.0.1:' + (fwd.localPort || '?')),
              h('span', { style: S.muted }, '→ :' + fwd.remotePort),
              fwd.active ? h('a', { href: fwd.url, target: '_blank', rel: 'noopener', style: { color: T.primary, marginLeft: 'auto' } }, fwd.url) : h('span', { style: { ...S.muted, marginLeft: 'auto' } }, tr('未启动', 'stopped')),
              h('button', { type: 'button', style: S.btnSm, onClick: () => openForward(fwd.id, !fwd.active) }, fwd.active ? tr('停止', 'Stop') : tr('启动', 'Start'))))) : null,
        tab === 'logs' ? h('div', { style: S.card },
          h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 8 } },
            h('span', { style: { ...S.muted, fontFamily: T.mono, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis' } }, logs.path || tr('远端日志', 'remote log')),
            h('button', { type: 'button', style: S.btnSm, disabled: !connected, onClick: loadLogs }, tr('刷新', 'Refresh'))),
          h('pre', { style: S.pre }, (logs.lines || []).join('\n') || tr('（空）', '(empty)'))) : null,
        tab === 'ui' ? h('div', { style: { ...S.col, gap: 8 } },
          connected && runtime.url
            ? [h('div', { style: { ...S.row, justifyContent: 'space-between' } },
              h('span', { style: S.muted }, runtime.origin),
              h('div', { style: S.row },
                h('button', { type: 'button', style: S.btnSm, onClick: () => setFrameKey(frameKey + 1) }, tr('重新载入', 'Reload')),
                h('a', { style: { ...S.btnSm, textDecoration: 'none' }, href: runtime.url, target: '_blank', rel: 'noopener' }, tr('新窗口打开', 'Open in new tab')))),
            h('iframe', {
              key: String(frameKey) + runtime.url,
              src: runtime.url,
              style: S.frame,
              sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads',
              title: tr('远端 DSH 界面', 'Remote DSH UI'),
            })]
            : h('div', { style: { ...S.card, color: T.muted } }, tr('连接后这里会显示该主机自己的 DSH 界面。', 'Once connected, this hosts its own DSH UI.'))) : null)

      return h('div', { style: S.wrap }, hostList, detail)
    }

    function apply(ctx) {
      if (typeof window === 'undefined') return
      if (document.getElementById('dsh-plugin-remote-drawer-style') === null) {
        const style = document.createElement('style')
        style.id = 'dsh-plugin-remote-drawer-style'
        style.textContent = DRAWER_CSS
        document.head.appendChild(style)
      }
      // Remote-role pages do not need the management UI; they exist to be the
      // remote half's browser face (and the deep-link target for later work).
      const slots = ctx.get('slots')
      if (!slots) return
      try {
        slots.inject('settings.section', () => slots.register({
          name: 'settings.section',
          id: NAME,
          order: 40,
          label: () => tr('远程主机', 'Remote hosts'),
        }, () => h(RemoteHostsPage)))
      } catch (error) {
        try { console.warn('[dsh-plugin-remote] settings section unavailable:', error) } catch { /* no console */ }
      }
      try {
        slots.inject('settings.section', () => slots.register({
          name: 'settings.section',
          id: NAME + '-workspaces',
          order: 41,
          label: () => tr('远程工作区', 'Remote workspaces'),
        }, () => h(RemoteWorkspacesPage)))
      } catch (error) {
        try { console.warn('[dsh-plugin-remote] workspaces section unavailable:', error) } catch { /* no console */ }
      }
      try {
        slots.inject('sidebar.footer.action', () => slots.register({
          name: 'sidebar.footer.action',
          id: NAME + '-sidebar',
          order: 10,
          label: () => tr('远程会话', 'Remote sessions'),
        }, () => h(RemoteSidebarAction)))
      } catch (error) {
        try { console.warn('[dsh-plugin-remote] sidebar action unavailable:', error) } catch { /* no console */ }
      }
      try {
        slots.inject('shell.overlay', () => slots.register({
          name: 'shell.overlay',
          id: NAME + '-drawer',
          order: 60,
        }, () => h(RemoteDrawer)))
      } catch (error) {
        try { console.warn('[dsh-plugin-remote] drawer unavailable:', error) } catch { /* no console */ }
      }
      // Sidebar rows for the remote sessions, kept in sync with the host's re-renders.
      try {
        watchRemoteSidebar()
        void refreshRemoteSidebar(true)
      } catch (error) {
        try { console.warn('[dsh-plugin-remote] sidebar rows unavailable:', error) } catch { /* no console */ }
      }
      // A native tab in the conversation area: remote sessions are read and driven here,
      // not in an <iframe> of the host's web UI.
      try {
        slots.inject('conversation.view', () => slots.register({
          name: 'conversation.view',
          id: NAME,
          order: 60,
          label: () => tr('远端', 'Remote'),
        }, () => h(RemoteView)))
      } catch (error) {
        try { console.warn('[dsh-plugin-remote] conversation view unavailable:', error) } catch { /* no console */ }
      }
    }

    exports.name = NAME
    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
