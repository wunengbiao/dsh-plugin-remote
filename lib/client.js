// dsh-plugin-remote — client half.
//
// Two jobs, one plugin:
//   1. Settings → 远程工作区: manage SSH machines, remote workspaces and the
//      sessions that live in them.
//   2. Fill DSH's own "choose a workspace directory" holes with a local/remote
//      picker. A remote pick becomes a local mirror directory (a path mapping),
//      so the host adopts it exactly like any local workspace.
//
// There is no IDE, no file tree, no editor and no remotely-running DSH here.
// Files are reached over SFTP by the rw_* tools; the browser half only manages
// the mapping and the picker.
window.__ModuleLoader__.load({
  id: 'dsh-plugin-remote',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')
    const h = React.createElement
    const ReactDOM = (() => { try { return require('react-dom') } catch { return null } })()
    const NAME = 'dsh-plugin-remote'
    const PREFIX = '/dsh-plugin-remote'
    const zh = !(typeof navigator !== 'undefined' && /^en/i.test(String(navigator.language || '')))
    const tr = (cn, en) => (zh ? cn : en)

    // ── design tokens ───────────────────────────────────────────────────────
    const v = (name, fallback) => 'var(' + name + ', ' + fallback + ')'
    const T = {
      bg: v('--dsw-alias-bg-layer-2', 'rgba(128,128,128,0.07)'),
      bg1: v('--dsw-alias-bg-layer-1', 'rgba(128,128,128,0.05)'),
      hover: v('--dsw-alias-interactive-bg-hover', 'rgba(128,128,128,0.10)'),
      border: v('--dsw-alias-border-l2', 'rgba(128,128,128,0.25)'),
      borderStrong: v('--dsw-alias-border-l3', 'rgba(128,128,128,0.4)'),
      label: v('--dsw-alias-label-primary', '#e4e4e7'),
      secondary: v('--dsw-alias-label-secondary', 'rgba(228,228,231,0.85)'),
      muted: v('--dsw-alias-label-tertiary', 'rgba(128,128,128,0.85)'),
      primary: v('--dsw-alias-button-primary-fill', '#2563eb'),
      // The dark theme's primary fill is a LIGHT brand colour, so its label must
      // be dark. Theme tokens for this exist, but a host with an older/custom
      // palette can leave them undefined; the body-attribute override below is
      // the guaranteed fallback (and the fallback here is light-theme white).
      onPrimary: 'var(--dpr-on-primary, #fff)',
      danger: v('--dsw-alias-state-error-primary', '#e06c75'),
      ok: v('--dsw-alias-state-success-primary', '#4caf7d'),
      warn: v('--dsw-alias-state-warn-primary', '#e6c07b'),
      link: v('--dsw-alias-link', '#4d9fff'),
      mono: 'var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)',
    }

    const CSS = [
      /* page */
      'body{--dpr-on-primary:#fff}',
      'body[data-ds-dark-theme]{--dpr-on-primary:#151517}',
      'body[data-ds-dark-theme] .dpr-btn.primary,body[data-ds-dark-theme] .dpr-tab[aria-selected="true"]{color:#151517}',
      '.dpr-page,.dpr-page *,.dpr-layer,.dpr-layer *{box-sizing:border-box}',
      '.dpr-page{display:flex;flex-direction:column;gap:18px;width:100%;padding:2px 0 28px;color:' + T.label + ';font-size:13px;line-height:1.5}',
      '.dpr-hero{display:flex;gap:14px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap}',
      '.dpr-hero h2{margin:0;font-size:16px;font-weight:650;letter-spacing:-.01em}',
      '.dpr-hero p{margin:4px 0 0;font-size:12px;color:' + T.muted + ';max-width:46em}',
      '.dpr-hero-actions{display:flex;gap:8px;flex-wrap:wrap}',
      '.dpr-section{display:flex;flex-direction:column;gap:10px;min-width:0}',
      '.dpr-section-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dpr-section-head strong{font-size:12.5px;font-weight:600}',
      '.dpr-section-head .dpr-count{font-size:11px;color:' + T.muted + ';min-width:1em}',
      '.dpr-section-head .dpr-spacer{flex:1 1 auto}',
      '.dpr-muted{color:' + T.muted + '}',
      '.dpr-mono{font-family:' + T.mono + ';font-size:11.5px}',
      /* buttons */
      '.dpr-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 11px;border-radius:8px;border:1px solid ' + T.borderStrong + ';background:transparent;color:' + T.label + ';font:inherit;font-size:12.5px;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}',
      '.dpr-btn:hover:not(:disabled){background:' + T.hover + '}',
      '.dpr-btn:disabled{cursor:not-allowed;color:' + T.muted + '}',
      '.dpr-btn.primary{background:' + T.primary + ';border-color:transparent;color:' + T.onPrimary + ';font-weight:600}',
      '.dpr-btn.primary:hover:not(:disabled){filter:brightness(1.06)}',
      '.dpr-btn.primary:disabled{background:' + T.primary + ';border-color:transparent;color:' + T.onPrimary + ';opacity:.45}',
      '.dpr-btn.danger{color:' + T.danger + '}',
      '.dpr-btn.sm{height:24px;padding:0 8px;font-size:11.5px;border-radius:7px}',
      '.dpr-btn.ghost{border-color:transparent}',
      '.dpr-btn.ghost:hover:not(:disabled){background:' + T.hover + '}',
      '.dpr-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:7px;border:1px solid transparent;background:transparent;color:' + T.muted + ';cursor:pointer;padding:0}',
      '.dpr-icon-btn:hover:not(:disabled){background:' + T.hover + ';color:' + T.label + '}',
      '.dpr-icon-btn:disabled{opacity:.4;cursor:not-allowed}',
      '.dpr-link{border:0;background:none;color:' + T.link + ';font:inherit;font-size:12px;cursor:pointer;padding:0}',
      '.dpr-link:hover{text-decoration:underline}',
      /* cards */
      '.dpr-card{border:1px solid ' + T.border + ';border-radius:10px;background:rgba(128,128,128,.05);background:color-mix(in srgb, ' + T.label + ' 5%, transparent);min-width:0}',
      '.dpr-card.pad{padding:12px}',
      '.dpr-host-list{display:flex;flex-direction:column;min-width:0}',
      '.dpr-host-row{display:flex;align-items:center;gap:10px;padding:9px 11px;min-width:0;border-bottom:1px solid ' + T.border + '}',
      '.dpr-host-row:last-child{border-bottom:0}',
      '.dpr-host-row:hover{background:' + T.hover + '}',
      '.dpr-avatar{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:8px;background:rgba(128,128,128,.12);background:color-mix(in srgb, ' + T.label + ' 9%, transparent);color:' + T.secondary + ';position:relative}',
      '.dpr-avatar .dpr-live{position:absolute;right:-1px;bottom:-1px;width:8px;height:8px;border-radius:50%;border:2px solid var(--dsw-alias-bg-layer-2,#fff);background:' + T.muted + '}',
      '.dpr-avatar .dpr-live[data-state="ok"]{background:' + T.ok + '}',
      '.dpr-avatar .dpr-live[data-state="error"]{background:' + T.danger + '}',
      '.dpr-avatar .dpr-live[data-state="testing"]{background:' + T.warn + '}',
      '.dpr-identity{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1 1 auto}',
      '.dpr-identity-top{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}',
      '.dpr-name{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:0 1 auto}',
      '.dpr-sub{font-size:11.5px;color:' + T.muted + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-tag{display:inline-flex;align-items:center;gap:3px;font-size:10.5px;line-height:16px;padding:0 6px;border-radius:999px;border:1px solid ' + T.border + ';color:' + T.muted + ';white-space:nowrap}',
      '.dpr-tag.ok{border-color:color-mix(in srgb, ' + T.ok + ' 45%, transparent);color:' + T.ok + '}',
      '.dpr-tag.warn{border-color:color-mix(in srgb, ' + T.warn + ' 45%, transparent);color:' + T.warn + '}',
      '.dpr-host-actions{display:flex;align-items:center;gap:2px;flex:none}',
      '.dpr-probe{font-size:11px;color:' + T.muted + ';white-space:nowrap;font-variant-numeric:tabular-nums;margin-right:2px}',
      '.dpr-probe[data-state="ok"]{color:' + T.ok + '}',
      '.dpr-probe[data-state="error"]{color:' + T.danger + ';max-width:150px;overflow:hidden;text-overflow:ellipsis}',
      /* workspaces */
      '.dpr-ws-list{display:flex;flex-direction:column;gap:8px}',
      '.dpr-ws{border:1px solid ' + T.border + ';border-radius:10px;background:rgba(128,128,128,.045);background:color-mix(in srgb, ' + T.label + ' 4.5%, transparent);min-width:0;overflow:hidden}',
      '.dpr-ws-head{display:flex;gap:10px;align-items:flex-start;padding:10px 11px 8px;min-width:0}',
      '.dpr-ws-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:7px;background:rgba(128,128,128,.1);background:color-mix(in srgb, ' + T.label + ' 8%, transparent);color:' + T.secondary + ';margin-top:1px}',
      '.dpr-ws-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.dpr-ws-title{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}',
      '.dpr-ws-title .dpr-name{font-size:13.5px}',
      '.dpr-ws-path{display:flex;align-items:center;gap:5px;min-width:0;font-size:11.5px;color:' + T.muted + '}',
      '.dpr-ws-path > span{flex:none}',
      '.dpr-ws-path code{flex:1 1 auto;min-width:0;font-family:' + T.mono + ';font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-ws-actions{flex:none;display:flex;align-items:center;gap:4px}',
      '.dpr-ws-warn{display:flex;align-items:center;gap:8px;padding:6px 11px;font-size:11.5px;color:' + T.warn + ';border-top:1px solid ' + T.border + '}',
      '.dpr-sessions{border-top:1px solid ' + T.border + ';padding:4px 0}',
      '.dpr-session{display:flex;align-items:center;gap:8px;padding:5px 11px;min-width:0;cursor:pointer;border:0;background:transparent;color:inherit;font:inherit;text-align:left;width:100%}',
      '.dpr-session:hover{background:' + T.hover + '}',
      '.dpr-session-dot{flex:none;width:6px;height:6px;border-radius:50%;background:' + T.muted + '}',
      '.dpr-session-dot[data-running="true"]{background:' + T.ok + ';box-shadow:0 0 0 3px color-mix(in srgb, ' + T.ok + ' 18%, transparent)}',
      '.dpr-session-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px}',
      '.dpr-session-title .dpr-blank{color:' + T.muted + ';font-style:italic}',
      '.dpr-session-time{flex:none;font-size:10.5px;color:' + T.muted + ';font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dpr-session-act{flex:none;display:flex;gap:2px;opacity:0;transition:opacity .12s ease}',
      '.dpr-session:hover .dpr-session-act,.dpr-session:focus-within .dpr-session-act{opacity:1}',
      '.dpr-session-empty{display:flex;align-items:center;gap:8px;padding:7px 11px;font-size:11.5px;color:' + T.muted + '}',
      '.dpr-session-more{padding:2px 11px 5px}',
      /* empty / helper */
      '.dpr-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:26px 18px;text-align:center;border:1px dashed ' + T.border + ';border-radius:12px;color:' + T.muted + '}',
      '.dpr-empty strong{color:' + T.label + ';font-size:13px;font-weight:600}',
      '.dpr-empty p{margin:0;font-size:12px;max-width:38em;line-height:1.6}',
      '.dpr-details{border:1px solid ' + T.border + ';border-radius:10px;padding:9px 12px}',
      '.dpr-details summary{cursor:pointer;font-size:12px;color:' + T.muted + ';list-style:none;display:flex;align-items:center;gap:6px}',
      '.dpr-details[open] summary svg{transform:rotate(90deg)}',
      '.dpr-details summary::-webkit-details-marker{display:none}',
      '.dpr-details[open] summary{margin-bottom:6px}',
      '.dpr-details ol{margin:0;padding-left:18px;color:' + T.muted + ';font-size:12px;line-height:1.7}',
      /* inputs */
      '.dpr-field{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.dpr-field > span{font-size:11.5px;color:' + T.muted + '}',
      '.dpr-input,.dpr-select,.dpr-textarea{width:100%;box-sizing:border-box;height:30px;padding:0 9px;border-radius:8px;border:1px solid ' + T.borderStrong + ';background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.12));color:' + T.label + ';font:inherit;font-size:12.5px;outline:none;transition:border-color .12s ease,box-shadow .12s ease}',
      '.dpr-textarea{height:auto;min-height:64px;padding:7px 9px;resize:vertical;line-height:1.5}',
      '.dpr-input:focus,.dpr-select:focus,.dpr-textarea:focus{border-color:' + T.link + ';box-shadow:0 0 0 3px color-mix(in srgb, ' + T.link + ' 18%, transparent)}',
      '.dpr-input::placeholder{color:' + T.muted + '}',
      '.dpr-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:' + T.secondary + ';cursor:pointer;user-select:none}',
      '.dpr-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}',
      '.dpr-grid3{display:grid;grid-template-columns:1fr 1fr 90px;gap:10px}',
      /* overlay + dialog */
      '.dpr-layer{position:fixed;inset:0;z-index:3000;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.32));animation:dpr-fade .12s ease-out}',
      '.dpr-dialog{display:flex;flex-direction:column;width:min(560px,96vw);max-height:calc(100dvh - 32px);min-height:0;background:var(--dsw-alias-bg-layer-1,#fff);color:' + T.label + ';border:1px solid ' + T.borderStrong + ';border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,.34);overflow:hidden;outline:none;animation:dpr-in .14s ease-out}',
      '.dpr-dialog.wide{width:min(740px,96vw)}',
      '.dpr-dialog.tall{height:min(700px,calc(100dvh - 32px))}',
      '.dpr-dialog-head{display:flex;align-items:flex-start;gap:12px;padding:14px 16px 12px;border-bottom:1px solid ' + T.border + ';flex:none}',
      '.dpr-dialog-head h3{margin:0;font-size:14.5px;font-weight:650}',
      '.dpr-dialog-head p{margin:2px 0 0;font-size:11.5px;color:' + T.muted + '}',
      '.dpr-dialog-body{padding:14px 16px;overflow:auto;min-height:0;flex:1 1 auto;display:flex;flex-direction:column;gap:12px}',
      '.dpr-dialog-foot{display:flex;align-items:center;gap:8px;justify-content:flex-end;padding:11px 16px;border-top:1px solid ' + T.border + ';flex:none;flex-wrap:wrap}',
      '.dpr-dialog-foot .dpr-foot-info{flex:1 1 auto;min-width:0;font-size:11.5px;color:' + T.muted + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-alert{display:flex;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb, ' + T.danger + ' 40%, transparent);background:color-mix(in srgb, ' + T.danger + ' 9%, transparent);color:' + T.danger + ';font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word}',
      '.dpr-note{font-size:11.5px;color:' + T.muted + ';line-height:1.55}',
      '.dpr-inline-note{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid ' + T.border + ';background:rgba(128,128,128,.06);color:' + T.secondary + ';font-size:12px;line-height:1.5}',
      '.dpr-ok{color:' + T.ok + ';font-size:12px}',
      '.dpr-notice{display:flex;align-items:center;gap:7px;padding:7px 10px;border-radius:8px;border:1px solid ' + T.border + ';font-size:12px;line-height:1.5;min-width:0}',
      '.dpr-notice.ok{color:' + T.ok + ';border-color:color-mix(in srgb, ' + T.ok + ' 38%, transparent);background:color-mix(in srgb, ' + T.ok + ' 8%, transparent)}',
      '.dpr-notice.error{color:' + T.danger + ';border-color:color-mix(in srgb, ' + T.danger + ' 38%, transparent);background:color-mix(in srgb, ' + T.danger + ' 8%, transparent)}',
      /* tabs */
      '.dpr-tabs{display:inline-flex;gap:2px;padding:3px;border-radius:9px;background:rgba(128,128,128,.13);background:color-mix(in srgb, ' + T.label + ' 9%, transparent);align-self:flex-start}',
      '.dpr-tab{height:24px;padding:0 12px;border:0;border-radius:7px;background:transparent;color:' + T.muted + ';font:inherit;font-size:12px;cursor:pointer}',
      '.dpr-tab[aria-selected="true"]{background:' + T.primary + ';color:' + T.onPrimary + ';font-weight:600}',
      /* picker */
      '.dpr-picker-tabs{display:flex;align-items:center;gap:8px;flex:none}',
      '.dpr-picker-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.dpr-picker-top .dpr-select{width:auto;min-width:180px;max-width:100%;flex:1 1 180px}',
      '.dpr-path-row{display:flex;gap:6px;align-items:center;min-width:0}',
      '.dpr-path-wrap{position:relative;flex:1 1 auto;min-width:0}',
      '.dpr-suggest{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:20;padding:4px;border-radius:9px;border:1px solid ' + T.borderStrong + ';background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 12px 32px rgba(0,0,0,.3);max-height:220px;overflow:auto}',
      '.dpr-suggest-row{display:flex;align-items:center;gap:7px;width:100%;padding:5px 7px;border:0;border-radius:6px;background:transparent;color:' + T.label + ';font:inherit;font-size:12px;text-align:left;cursor:pointer;min-width:0}',
      '.dpr-suggest-row[aria-selected="true"],.dpr-suggest-row:hover{background:' + T.hover + '}',
      '.dpr-suggest-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-chips{display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:11.5px;color:' + T.muted + '}',
      '.dpr-chip{height:23px;padding:0 8px;border-radius:6px;border:1px solid ' + T.border + ';background:transparent;color:' + T.secondary + ';font-family:' + T.mono + ';font-size:10.5px;cursor:pointer;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-chip:hover{background:' + T.hover + ';color:' + T.label + '}',
      '.dpr-browser{display:flex;flex-direction:column;min-height:0;flex:1 1 auto;border:1px solid ' + T.border + ';border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.08))}',
      '.dpr-browser-bar{display:flex;align-items:center;gap:4px;padding:5px 6px;border-bottom:1px solid ' + T.border + ';flex:none;min-width:0}',
      '.dpr-crumbs{display:flex;align-items:center;gap:1px;min-width:0;overflow:auto;flex:1 1 auto;scrollbar-width:none}',
      '.dpr-crumbs::-webkit-scrollbar{display:none}',
      '.dpr-crumb{height:22px;padding:0 5px;border:0;border-radius:5px;background:transparent;color:' + T.muted + ';font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}',
      '.dpr-crumb:hover{background:' + T.hover + ';color:' + T.label + '}',
      '.dpr-crumb.last{color:' + T.label + '}',
      '.dpr-browser-list{flex:1 1 auto;min-height:0;overflow:auto;padding:3px}',
      '.dpr-browser-row{display:flex;align-items:center;gap:8px;width:100%;min-height:30px;padding:3px 7px;border:0;border-radius:6px;background:transparent;color:' + T.label + ';font:inherit;font-size:12.5px;text-align:left;cursor:pointer;min-width:0}',
      '.dpr-browser-row:hover{background:' + T.hover + '}',
      '.dpr-browser-row[disabled]{cursor:default;color:' + T.muted + '}',
      '.dpr-browser-row .dpr-row-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-browser-row .dpr-row-meta{flex:none;font-size:10.5px;color:' + T.muted + ';font-variant-numeric:tabular-nums}',
      '.dpr-browser-empty{padding:18px 10px;text-align:center;color:' + T.muted + ';font-size:12px}',
      '.dpr-browser-foot{display:flex;align-items:center;gap:8px;padding:6px 8px;border-top:1px solid ' + T.border + ';flex:none;min-width:0}',
      '.dpr-browser-foot .dpr-current{flex:1 1 auto;min-width:0;font-family:' + T.mono + ';font-size:10.5px;color:' + T.muted + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-import{display:flex;flex-direction:column;gap:2px;max-height:190px;overflow:auto;border:1px solid ' + T.border + ';border-radius:9px;padding:3px}',
      '.dpr-import-row{display:flex;align-items:center;gap:8px;padding:5px 7px;border-radius:6px;min-width:0}',
      '.dpr-import-row:hover{background:' + T.hover + '}',
      '.dpr-import-row .dpr-import-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}',
      '.dpr-import-row strong{font-size:12px;font-weight:600}',
      '.dpr-import-row span{font-size:10.5px;color:' + T.muted + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-spin{display:inline-block;width:12px;height:12px;border:1.5px solid ' + T.borderStrong + ';border-top-color:' + T.label + ';border-radius:50%;animation:dpr-spin .8s linear infinite}',
      /* row / hover / header marks (rendered outside the settings page) */
      '.dpr-mark{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border-radius:4px;color:' + T.ok + ';flex:none}',
      '.dpr-hover{border:1px solid ' + T.border + ';border-radius:8px;padding:7px 9px;margin:6px 0 2px;background:var(--dsw-alias-hovercard-bg,rgba(128,128,128,.12));color:' + T.label + ';font-size:11.5px;line-height:1.5;max-width:280px}',
      '.dpr-hover .dpr-hover-row{display:flex;gap:6px;align-items:baseline;min-width:0}',
      '.dpr-hover .dpr-hover-k{flex:none;color:' + T.muted + ';font-size:10.5px;min-width:3.2em}',
      '.dpr-hover .dpr-hover-v{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:' + T.mono + ';font-size:10.5px}',
      '.dpr-chip-remote{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;border:1px solid ' + T.border + ';color:' + T.secondary + ';font-size:11px;max-width:220px}',
      '.dpr-chip-remote span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '@keyframes dpr-spin{to{transform:rotate(360deg)}}',
      '@keyframes dpr-fade{from{opacity:0}to{opacity:1}}',
      '@keyframes dpr-in{from{opacity:0;transform:translateY(6px) scale(.985)}to{opacity:1;transform:none}}',
      '@media (max-width:640px){.dpr-grid2,.dpr-grid3{grid-template-columns:1fr}.dpr-ws-head{flex-wrap:wrap}.dpr-ws-actions{width:100%;justify-content:flex-end}.dpr-dialog{width:calc(100vw - 16px)}.dpr-layer{padding:8px}}',
    ].join('\n')

    function ensureCss () {
      if (typeof document === 'undefined') return
      if (document.getElementById('dpr-style') !== null) return
      const style = document.createElement('style')
      style.id = 'dpr-style'
      style.textContent = CSS
      document.head.appendChild(style)
    }

    /**
     * Keep the label on primary fills readable in any theme.
     *
     * The brand primary fill flips from near-black (light theme) to near-white
     * (dark theme). A plugin cannot assume which token a given DSH build uses
     * for the matching foreground, so measure the actual fill and pick black or
     * white by relative luminance. Re-run when the theme attribute or the OS
     * colour scheme changes.
     */
    let primaryInkTimer = 0
    function syncPrimaryInk () {
      if (typeof document === 'undefined' || !document.body) return
      const probe = document.createElement('span')
      probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0;overflow:hidden;color:var(--dsw-alias-button-primary-fill,#000)'
      document.body.appendChild(probe)
      let rgb = null
      try { rgb = getComputedStyle(probe).color } catch { /* keep the CSS fallback */ }
      probe.remove()
      if (!rgb) return
      const match = String(rgb).match(/rgba?\(([^)]+)\)/)
      if (!match) return
      const parts = match[1].split(',').map((value) => Number(value.trim()))
      if (parts.length < 3 || parts.some((value) => !Number.isFinite(value))) return
      const channel = (value) => {
        const s = value / 255
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
      }
      const luminance = 0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
      document.body.style.setProperty('--dpr-on-primary', luminance > 0.5 ? '#151517' : '#ffffff')
    }
    function watchPrimaryInk (ctx) {
      syncPrimaryInk()
      requestAnimationFrame(syncPrimaryInk)
      const later = setTimeout(syncPrimaryInk, 250)
      const observer = typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
          if (primaryInkTimer) return
          primaryInkTimer = setTimeout(() => { primaryInkTimer = 0; syncPrimaryInk() }, 40)
        })
        : null
      if (observer) observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-ds-dark-theme'] })
      if (observer) observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-ds-dark-theme'] })
      const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
      const onScheme = () => syncPrimaryInk()
      if (media && typeof media.addEventListener === 'function') media.addEventListener('change', onScheme)
      const onFocus = () => syncPrimaryInk()
      window.addEventListener('focus', onFocus)
      ctx.effect(() => () => {
        clearTimeout(later)
        if (primaryInkTimer) clearTimeout(primaryInkTimer)
        if (observer) observer.disconnect()
        if (media && typeof media.removeEventListener === 'function') media.removeEventListener('change', onScheme)
        window.removeEventListener('focus', onFocus)
      }, 'dsh-plugin-remote.primary-ink')
    }

    // ── small utilities ─────────────────────────────────────────────────────
    function apiPath (path) {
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

    async function api (method, path, body) {
      const opts = { method, headers: {}, credentials: 'same-origin' }
      if (body !== undefined) {
        opts.headers['content-type'] = 'application/json'
        opts.body = JSON.stringify(body)
      }
      const res = await fetch(apiPath(path), opts)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const error = new Error(String((data && (data.error || data.message)) || ('HTTP ' + res.status)))
        error.code = String((data && data.code) || '')
        error.status = res.status
        throw error
      }
      return data
    }

    const q = (value) => encodeURIComponent(String(value === undefined || value === null ? '' : value))

    function messageOf (error) {
      return String((error && error.message) || error || '')
    }

    function browseMessage (error) {
      const message = messageOf(error)
      switch (error && error.code) {
        case 'missing': return tr('目录不存在：', 'No such directory: ') + (error.path || '')
        case 'permission': return tr('没有权限读取：', 'Permission denied: ') + (error.path || '')
        case 'not-directory': return tr('不是目录：', 'Not a directory: ') + (error.path || '')
        case 'timeout': return tr('连接超时，请重试。', 'The host timed out; try again.')
        case 'auth': return tr('SSH 认证失败，请检查机器凭据。', 'SSH authentication failed; check the machine credentials.')
        default: return message
      }
    }

    function relTime (ms) {
      if (!ms) return ''
      const diff = Date.now() - Number(ms)
      if (!Number.isFinite(diff) || diff < 0) return ''
      if (diff < 60e3) return tr('刚刚', 'just now')
      if (diff < 3600e3) return Math.round(diff / 60e3) + tr(' 分钟前', 'm ago')
      if (diff < 86400e3) return Math.round(diff / 3600e3) + tr(' 小时前', 'h ago')
      if (diff < 7 * 86400e3) return Math.round(diff / 86400e3) + tr(' 天前', 'd ago')
      return new Date(Number(ms)).toLocaleDateString()
    }

    function shortStamp (iso) {
      if (!iso) return ''
      const time = Date.parse(iso)
      return Number.isFinite(time) ? relTime(time) : ''
    }

    function baseName (dir) {
      const value = String(dir || '').replace(/\/+$/, '')
      if (value === '' || value === '/') return '/'
      return value.slice(value.lastIndexOf('/') + 1) || value
    }

    function trimSlash (value) {
      return String(value || '').replace(/\/+$/, '') || '/'
    }

    function isUnderPath (cwd, dir) {
      if (!cwd || !dir) return false
      const base = trimSlash(dir)
      const value = trimSlash(cwd)
      return value === base || value.startsWith(base + '/')
    }

    /** A short display title, including for mirrors created by older versions. */
    function mirrorTitle (mirror) {
      const title = String(mirror.title || '')
      if (title === '') return baseName(mirror.remotePath)
      const legacy = String(mirror.host || '') + ' · ' + String(mirror.remotePath || '')
      if (title === legacy) return mirror.host + ' · ' + baseName(mirror.remotePath)
      return title
    }

    function mirrorForCwd (cwd, mirrors) {
      if (!cwd) return null
      let best = null
      for (const mirror of mirrors || []) {
        if (!isUnderPath(cwd, mirror.dir)) continue
        if (best === null || mirror.dir.length > best.dir.length) best = mirror
      }
      return best
    }

    function formatBytes (n) {
      const value = Number(n) || 0
      if (value < 1024) return value + ' B'
      if (value < 1024 * 1024) return (value / 1024).toFixed(value < 10 * 1024 ? 1 : 0) + ' KB'
      if (value < 1024 * 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB'
      return (value / 1024 / 1024 / 1024).toFixed(1) + ' GB'
    }

    // ── icons ──────────────────────────────────────────────────────────────
    function svg (props, children) {
      return h('svg', { width: props.size || 14, height: props.size || 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: props.weight || 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, children)
    }
    function monitorIcon (size) {
      return svg({ size }, [
        h('rect', { key: 'r', x: 1.5, y: 2.5, width: 13, height: 8.5, rx: 1.6 }),
        h('path', { key: 's', d: 'M5.5 14h5M8 11v3' }),
      ])
    }
    function folderIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M1.8 4.2h4l1.2 1.4h7.2v6.6a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V4.2Z' })])
    }
    function closeIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M3.5 3.5l9 9M12.5 3.5l-9 9' })])
    }
    function chevronIcon (size, dir) {
      const d = dir === 'right' ? 'M6 3.5l4.5 4.5L6 12.5' : dir === 'up' ? 'M3.5 10l4.5-4.5L12.5 10' : 'M3.5 6L8 10.5 12.5 6'
      return svg({ size }, [h('path', { key: 'p', d })])
    }
    function plusIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M8 3v10M3 8h10' })])
    }
    function refreshIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5V6H9.5' })])
    }
    function trashIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.6 8.2h6.8l.6-8.2M6.6 7v3.4M9.4 7v3.4' })])
    }
    function editIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M10.5 2.8l2.7 2.7-7.4 7.4-3.3.6.6-3.3 7.4-7.4Z' })])
    }
    function checkIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M2.8 8.4l3.2 3.2 7.2-7.4' })])
    }
    function archiveIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M2.5 5.5h11v8h-11zM1.8 2.5h12.4v3H1.8zM6.4 8.5h3.2' })])
    }
    function alertIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M8 2.2l6 11H2l6-11ZM8 6.2v3.2M8 11.4v.2' })])
    }

    // ── remote state (hosts + mirrors from the host half) ──────────────────
    const remoteStore = {
      hosts: [],
      mirrors: [],
      loaded: false,
      loading: false,
      error: '',
      at: 0,
      listeners: new Set(),
      subscribe (listener) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      },
      notify () {
        for (const listener of this.listeners) {
          try { listener() } catch { /* one bad subscriber must not stop the rest */ }
        }
      },
      async load (force) {
        if (this.loading) return
        if (!force && Date.now() - this.at < 2500) return
        this.loading = true
        this.notify()
        try {
          const [hostData, mirrorData] = await Promise.all([
            api('GET', PREFIX + '/hosts'),
            api('GET', PREFIX + '/workspaces'),
          ])
          this.hosts = Array.isArray(hostData.hosts) ? hostData.hosts : []
          this.mirrors = Array.isArray(mirrorData.rows) ? mirrorData.rows : []
          this.error = ''
          this.loaded = true
          this.at = Date.now()
        } catch (error) {
          this.error = messageOf(error)
          this.loaded = true
        } finally {
          this.loading = false
          this.notify()
        }
      },
    }

    /** React hook over the module store above. */
    function useRemoteStore () {
      const [, setTick] = React.useState(0)
      React.useEffect(() => remoteStore.subscribe(() => setTick((n) => n + 1)), [])
      return remoteStore
    }

    /** Client services captured from ctx.inject (absent in minimal embeddings). */
    const services = { uiWorkspace: null, workspaces: null, sessions: null }

    // ── modal shell (ported to <body>; inline fixed overlays lose clicks) ──
    function portalize (children) {
      if (ReactDOM && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined') {
        return ReactDOM.createPortal(children, document.body)
      }
      return children
    }

    function ModalShell (props) {
      const { open, title, subtitle, onClose, children, footer, widthClass, tall, onEscape, icon } = props
      const dialogRef = React.useRef(null)
      const closeRef = React.useRef(onClose)
      const escapeRef = React.useRef(onEscape)
      const backdrop = React.useRef(false)
      closeRef.current = onClose
      escapeRef.current = onEscape

      React.useEffect(() => {
        if (!open) return undefined
        const previous = typeof document !== 'undefined' ? document.activeElement : null
        const node = dialogRef.current
        const target = node && typeof node.querySelector === 'function'
          ? (node.querySelector('[data-autofocus]') || node)
          : node
        const timer = setTimeout(() => { try { target.focus() } catch { /* not focusable */ } }, 30)
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (escapeRef.current && escapeRef.current() === true) return
            closeRef.current()
            return
          }
          if (event.key !== 'Tab' || node === null) return
          const items = node.querySelectorAll('button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')
          if (items.length === 0) return
          const first = items[0]
          const last = items[items.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
        }
        window.addEventListener('keydown', onKey, true)
        return () => {
          clearTimeout(timer)
          window.removeEventListener('keydown', onKey, true)
          try { if (previous && typeof previous.focus === 'function') previous.focus() } catch { /* gone */ }
        }
      }, [open])

      if (!open) return null
      const layer = h('div', {
        className: 'dpr-layer',
        onMouseDown: (event) => { backdrop.current = event.target === event.currentTarget },
        onClick: (event) => {
          if (backdrop.current && event.target === event.currentTarget) {
            backdrop.current = false
            closeRef.current()
          }
          backdrop.current = false
        },
      }, h('div', {
        ref: dialogRef,
        className: 'dpr-dialog' + (widthClass ? ' ' + widthClass : '') + (tall ? ' tall' : ''),
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        tabIndex: -1,
      },
      h('div', { className: 'dpr-dialog-head' },
        icon ? h('div', { className: 'dpr-avatar' }, icon) : null,
        h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
          h('h3', null, title),
          subtitle ? h('p', null, subtitle) : null),
        h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('关闭', 'Close'), onClick: onClose }, closeIcon(15))),
      h('div', { className: 'dpr-dialog-body' }, children),
      footer ? h('div', { className: 'dpr-dialog-foot' }, footer) : null))
      return portalize(layer)
    }

    function Field (props) {
      return h('label', { className: 'dpr-field' }, h('span', null, props.label), props.children)
    }

    function Alert (props) {
      if (!props.children) return null
      return h('div', { className: 'dpr-alert' }, alertIcon(13), h('div', { style: { flex: '1 1 auto', minWidth: 0 } }, props.children))
    }

    // ── host editor ────────────────────────────────────────────────────────
    const EMPTY_HOST = {
      id: '', name: '', host: '', port: 22, username: '', password: '', passphrase: '',
      privateKeyPath: '', useAgent: false, keyboardInteractive: false, backend: 'native',
      hostKeyMode: 'accept-new', useSshConfig: false, sshConfigName: '', hasPassword: false,
    }

    function HostEditor (props) {
      const { open, value, onClose, onSaved } = props
      const store = useRemoteStore()
      const [form, setForm] = React.useState(EMPTY_HOST)
      const [entries, setEntries] = React.useState([])
      const [filter, setFilter] = React.useState('')
      const [error, setError] = React.useState('')
      const [saving, setSaving] = React.useState(false)
      const [showImport, setShowImport] = React.useState(false)

      React.useEffect(() => {
        if (!open) return
        setForm(Object.assign({}, EMPTY_HOST, value || {}, { password: '', passphrase: '' }))
        setError('')
        setFilter('')
        setShowImport((value && !value.id) ? true : false)
        let alive = true
        api('GET', PREFIX + '/ssh-config')
          .then((data) => { if (alive) setEntries(Array.isArray(data.aliases) ? data.aliases : []) })
          .catch(() => { if (alive) setEntries([]) })
        return () => { alive = false }
      }, [open, value])

      const set = (key, kind) => (event) => {
        const raw = event && event.target ? event.target : { value: event, checked: event, type: kind }
        const next = raw.type === 'checkbox' ? raw.checked : raw.value
        setForm((prev) => Object.assign({}, prev, { [key]: next }))
      }

      const importEntry = (entry) => {
        setForm((prev) => Object.assign({}, prev, {
          name: prev.name || entry.alias,
          host: entry.alias,
          sshConfigName: entry.alias,
          useSshConfig: true,
          username: entry.user || prev.username || '',
          port: entry.port || prev.port || 22,
        }))
        setShowImport(false)
        setFilter('')
      }

      const save = async () => {
        if (saving) return
        const alias = String(form.useSshConfig ? (form.sshConfigName || form.host) : form.host).trim()
        if (alias === '') { setError(tr('请填写主机或 ~/.ssh/config 别名。', 'A host or SSH-config alias is required.')); return }
        setSaving(true)
        setError('')
        try {
          await api('POST', PREFIX + '/hosts', {
            action: form.id ? 'update' : 'add',
            host: Object.assign({}, form, {
              host: alias,
              sshConfigName: form.useSshConfig ? alias : form.sshConfigName,
              name: String(form.name || '').trim() || alias,
            }),
          })
          await store.load(true)
          if (onSaved) onSaved()
          onClose()
        } catch (error) {
          setError(messageOf(error))
        } finally {
          setSaving(false)
        }
      }

      const usable = entries.filter((entry) => !/^[\s\-–—_.:]+$/.test(entry.alias))
      const matches = usable.filter((entry) => {
        const needle = filter.trim().toLowerCase()
        if (needle === '') return true
        return (entry.alias + ' ' + (entry.hostName || '') + ' ' + (entry.user || '')).toLowerCase().includes(needle)
      })
      const importRows = matches.slice(0, 40).map((entry) => {
        const detail = [entry.user ? entry.user + '@' : '', entry.hostName || entry.alias, entry.port && entry.port !== 22 ? ':' + entry.port : ''].join('')
        return h('div', { key: entry.alias, className: 'dpr-import-row' },
          h('div', { className: 'dpr-import-main' },
            h('strong', null, entry.alias),
            h('span', null, detail)),
          h('button', { type: 'button', className: 'dpr-btn sm', onClick: () => importEntry(entry) }, tr('使用', 'Use')))
      })
      const importList = usable.length === 0
        ? h('div', { className: 'dpr-note' }, tr('没有读到 ~/.ssh/config 里的具体主机。', 'No concrete host found in ~/.ssh/config.'))
        : h('div', { className: 'dpr-import' }, importRows)

      return h(ModalShell, {
        open,
        title: form.id ? tr('编辑机器', 'Edit machine') : tr('添加机器', 'Add machine'),
        subtitle: tr('凭据只保存在本机；主机名可以直接写 ~/.ssh/config 里的别名。', 'Credentials stay on this machine; the host may be an ~/.ssh/config alias.'),
        onClose,
        icon: monitorIcon(15),
        footer: [
          h('button', { key: 'import', type: 'button', className: 'dpr-btn ghost', style: { marginRight: 'auto' }, onClick: () => setShowImport((v) => !v) }, showImport ? tr('收起导入', 'Hide import') : tr('从 ~/.ssh/config 导入', 'Import from ~/.ssh/config')),
          h('button', { key: 'cancel', type: 'button', className: 'dpr-btn', onClick: onClose }, tr('取消', 'Cancel')),
          h('button', { key: 'save', type: 'button', className: 'dpr-btn primary', disabled: saving, onClick: save }, saving ? tr('保存中…', 'Saving…') : tr('保存机器', 'Save')),
        ],
      },
      h(Alert, null, error),
      showImport ? h('div', { className: 'dpr-section' },
        h('div', { className: 'dpr-section-head' }, h('strong', null, tr('系统主机', 'System hosts')), h('span', { className: 'dpr-spacer' }), h('span', { className: 'dpr-count' }, usable.length + tr(' 条', ''))),
        h('input', { className: 'dpr-input', placeholder: tr('搜索别名、主机或用户', 'Filter aliases, hosts or users'), value: filter, onChange: (e) => setFilter(e.target.value) }),
        importList) : null,
      h('div', { className: 'dpr-grid2' },
        h(Field, { label: tr('名称', 'Name') }, h('input', { className: 'dpr-input', value: form.name, onChange: set('name'), placeholder: 'prod-web' })),
        h(Field, { label: tr('主机 / 别名', 'Host / alias') }, h('input', { className: 'dpr-input', value: form.host, onChange: (event) => {
          const next = event.target.value
          setForm((prev) => Object.assign({}, prev, { host: next, useSshConfig: prev.useSshConfig || entries.some((entry) => entry.alias === next), sshConfigName: prev.useSshConfig || entries.some((entry) => entry.alias === next) ? next : prev.sshConfigName }))
        }, placeholder: '10.0.0.5 / Awalife-CN1' }))),
      h('div', { className: 'dpr-grid3' },
        h(Field, { label: tr('端口', 'Port') }, h('input', { className: 'dpr-input', value: form.port, inputMode: 'numeric', onChange: (event) => setForm((prev) => Object.assign({}, prev, { port: event.target.value })) })),
        h(Field, { label: tr('用户', 'User') }, h('input', { className: 'dpr-input', value: form.username, onChange: set('username'), placeholder: 'root' })),
        h(Field, { label: tr('后端', 'Backend') }, h('select', { className: 'dpr-select', value: form.backend, onChange: set('backend') },
          h('option', { value: 'native' }, 'ssh2'),
          h('option', { value: 'openssh' }, 'openssh')))),
      h('label', { className: 'dpr-check' },
        h('input', { type: 'checkbox', checked: !!form.useSshConfig, onChange: (event) => setForm((prev) => Object.assign({}, prev, { useSshConfig: event.target.checked, sshConfigName: event.target.checked ? (prev.sshConfigName || prev.host) : prev.sshConfigName })) }),
        tr('按 ~/.ssh/config 别名解析（密钥、端口、跳板机随配置生效）', 'Resolve as an ~/.ssh/config alias (keys, port and jump host follow the config)')),
      h('div', { className: 'dpr-grid2' },
        h(Field, { label: form.useSshConfig ? tr('密码（可选）', 'Password (optional)') : tr('密码（可选）', 'Password (optional)') },
          h('input', { className: 'dpr-input', type: 'password', value: form.password, onChange: set('password'), placeholder: form.hasPassword ? tr('已保存，留空保持不变', 'Saved; leave empty to keep') : tr('留空则使用密钥 / agent', 'empty = key / agent') })),
        h(Field, { label: tr('私钥路径（可选）', 'Private key (optional)') }, h('input', { className: 'dpr-input', value: form.privateKeyPath, onChange: set('privateKeyPath'), placeholder: '~/.ssh/id_ed25519' }))),
      h('div', { className: 'dpr-grid2' },
        h(Field, { label: tr('主机指纹', 'Host key policy') }, h('select', { className: 'dpr-select', value: form.hostKeyMode, onChange: set('hostKeyMode') },
          h('option', { value: 'accept-new' }, tr('首次信任（accept-new）', 'accept-new')),
          h('option', { value: 'verify' }, tr('严格校验（verify）', 'verify')),
          h('option', { value: 'off' }, tr('不校验（off）', 'off')))),
        h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '14px', paddingBottom: '4px' } },
          h('label', { className: 'dpr-check' }, h('input', { type: 'checkbox', checked: !!form.useAgent, onChange: set('useAgent', 'checkbox') }), 'ssh-agent'),
          h('label', { className: 'dpr-check' }, h('input', { type: 'checkbox', checked: !!form.keyboardInteractive, onChange: set('keyboardInteractive', 'checkbox') }), 'keyboard-interactive'))))
    }

    // ── confirm ────────────────────────────────────────────────────────────
    function ConfirmDialog (props) {
      const { state, onClose } = props
      if (!state) return null
      return h(ModalShell, {
        open: true,
        title: state.title || tr('请确认', 'Please confirm'),
        subtitle: state.subtitle || '',
        onClose,
        icon: state.danger ? alertIcon(15) : null,
        footer: [
          h('button', { key: 'c', type: 'button', className: 'dpr-btn', onClick: onClose }, tr('取消', 'Cancel')),
          h('button', {
            key: 'ok',
            type: 'button',
            className: 'dpr-btn ' + (state.danger ? 'danger' : 'primary'),
            style: state.danger ? { borderColor: 'color-mix(in srgb, ' + T.danger + ' 45%, transparent)' } : undefined,
            onClick: async () => { await state.onConfirm() },
          }, state.confirmLabel || tr('确认', 'Confirm')),
        ],
      }, h('div', { className: 'dpr-note', style: { fontSize: 12.5, color: T.secondary } }, state.message))
    }

    // ── session helpers ────────────────────────────────────────────────────
    function sessionTitle (session) {
      if (!session) return ''
      return session.title || session.displayTitle || session.id
    }

    function sessionRowsFor (mirror, workspaceSnapshot, sessionSnapshot, mirrors) {
      const workspace = workspaceSnapshot && Array.isArray(workspaceSnapshot.items)
        ? (workspaceSnapshot.items.find((item) => mirror.workspaceId && item.workspaceId === mirror.workspaceId)
          || workspaceSnapshot.items.find((item) => trimSlash(item.path) === trimSlash(mirror.dir))
          || null)
        : null
      const archived = new Set((workspaceSnapshot && workspaceSnapshot.archivedSessionIds) || [])
      const ids = new Set(workspace && Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [])
      // A session created before the workspace was (re)registered is not in
      // sessionIds. Its cwd still maps onto exactly one mirror, so adopt it for
      // display — otherwise re-adding a directory hides its history.
      const byId = (sessionSnapshot && sessionSnapshot.byId) || {}
      for (const id of Object.keys(byId)) {
        if (ids.has(id) || archived.has(id)) continue
        const summary = byId[id]
        if (!summary || summary.parentId) continue
        const owner = mirrorForCwd(summary.cwd, mirrors)
        if (owner && owner.dir === mirror.dir) ids.add(id)
      }
      const rows = []
      for (const id of ids) {
        if (archived.has(id)) continue
        const summary = byId[id]
        if (!summary || summary.parentId) continue
        rows.push(summary)
      }
      rows.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
      return { workspace, rows }
    }

    async function ensureWorkspaceId (mirror, workspaceSnapshot) {
      const visible = workspaceSnapshot && Array.isArray(workspaceSnapshot.items)
        ? (workspaceSnapshot.items.find((item) => mirror.workspaceId && item.workspaceId === mirror.workspaceId)
          || workspaceSnapshot.items.find((item) => trimSlash(item.path) === trimSlash(mirror.dir))
          || null)
        : null
      if (visible) return visible.workspaceId
      if (!services.workspaces || typeof services.workspaces.create !== 'function') {
        if (mirror.workspaceId) return mirror.workspaceId
        throw new Error(tr('当前宿主没有工作区服务，无法打开。', 'This host does not expose the workspace service.'))
      }
      // Idempotent: creates the registration, or returns the existing one under
      // its canonical path (the spelling may differ from mirror.dir).
      const view = await services.workspaces.create({ path: mirror.dir })
      await remoteStore.load(true)
      return view.workspaceId
    }

    // ── settings page ──────────────────────────────────────────────────────
    function RemoteWorkspacesPage (props) {
      const store = useRemoteStore()
      const workspaceSnapshot = typeof props.useWorkspaces === 'function' ? props.useWorkspaces((value) => value) : null
      const sessionSnapshot = typeof props.useSessions === 'function' ? props.useSessions((value) => value) : null
      const [editor, setEditor] = React.useState(null)
      const [picker, setPicker] = React.useState(null)
      const [confirm, setConfirm] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState(null)
      const [probes, setProbes] = React.useState({})
      const [expanded, setExpanded] = React.useState({})

      React.useEffect(() => {
        void store.load(true)
        const timer = setInterval(() => { void store.load() }, 12000)
        const onFocus = () => { void store.load(true) }
        window.addEventListener('focus', onFocus)
        return () => {
          clearInterval(timer)
          window.removeEventListener('focus', onFocus)
        }
      }, [])

      const probeHost = async (host) => {
        setProbes((prev) => Object.assign({}, prev, { [host.id]: { state: 'testing' } }))
        try {
          const data = await api('POST', PREFIX + '/test', { id: host.id })
          setProbes((prev) => Object.assign({}, prev, { [host.id]: { state: 'ok', latencyMs: data.latencyMs, home: data.home } }))
          await store.load(true)
        } catch (error) {
          setProbes((prev) => Object.assign({}, prev, { [host.id]: { state: 'error', error: messageOf(error) } }))
        }
      }

      const saveMessage = (text, tone) => setNotice({ text, tone: tone || 'ok' })

      const openWorkspace = async (mirror) => {
        if (busy) return
        setBusy('open:' + mirror.dir)
        setNotice(null)
        try {
          const id = await ensureWorkspaceId(mirror, workspaceSnapshot)
          if (!services.uiWorkspace || typeof services.uiWorkspace.openWorkspace !== 'function') throw new Error(tr('当前宿主不支持打开工作区。', 'Opening workspaces is unavailable here.'))
          if (props.close) props.close()
          await services.uiWorkspace.openWorkspace(id)
        } catch (error) {
          saveMessage(messageOf(error), 'error')
        } finally {
          setBusy('')
        }
      }

      const newSession = async (mirror) => {
        if (busy) return
        setBusy('new:' + mirror.dir)
        setNotice(null)
        try {
          const id = await ensureWorkspaceId(mirror, workspaceSnapshot)
          if (!services.uiWorkspace || typeof services.uiWorkspace.startSession !== 'function') throw new Error(tr('当前宿主不支持新建会话。', 'Starting sessions is unavailable here.'))
          if (props.close) props.close()
          services.uiWorkspace.startSession(id)
        } catch (error) {
          saveMessage(messageOf(error), 'error')
        } finally {
          setBusy('')
        }
      }

      const openSession = (sessionId) => {
        if (!services.uiWorkspace) return
        if (props.close) props.close()
        services.uiWorkspace.openSession(sessionId)
      }

      const archiveSession = (session) => {
        setConfirm({
          title: tr('归档会话？', 'Archive this session?'),
          message: tr('“', '') + sessionTitle(session) + tr('”会从会话列表隐藏，记录仍然保留，可以随时恢复。', '” is hidden from the list; its record is kept and can be restored.'),
          confirmLabel: tr('归档', 'Archive'),
          onConfirm: async () => {
            setConfirm(null)
            setBusy('archive:' + session.id)
            try {
              if (services.uiWorkspace && typeof services.uiWorkspace.archiveSession === 'function') {
                await services.uiWorkspace.archiveSession(session.id, { stopActivity: true })
              } else if (services.workspaces && typeof services.workspaces.archiveSession === 'function') {
                await services.workspaces.archiveSession(session.id, { stopActivity: true })
              } else {
                throw new Error(tr('当前宿主不支持归档会话。', 'Archiving sessions is unavailable here.'))
              }
              saveMessage(tr('已归档会话。', 'Session archived.'))
            } catch (error) {
              saveMessage(messageOf(error), 'error')
            } finally {
              setBusy('')
            }
          },
        })
      }

      const removeWorkspace = (mirror) => {
        setConfirm({
          title: tr('删除远程工作区？', 'Delete this remote workspace?'),
          message: tr('将删除本地映射目录和 DSH 中的工作区登记。远端目录不会被修改；本地会话记录会保留但不再显示。', 'The local mapping and the DSH workspace registration are removed. The remote directory is untouched; local session logs are kept but hidden.'),
          confirmLabel: tr('删除工作区', 'Delete workspace'),
          danger: true,
          onConfirm: async () => {
            setConfirm(null)
            setBusy('remove:' + mirror.dir)
            try {
              await api('POST', PREFIX + '/workspace', { action: 'delete', dir: mirror.dir })
              await store.load(true)
              saveMessage(tr('已删除工作区。', 'Workspace removed.'))
            } catch (error) {
              saveMessage(messageOf(error), 'error')
            } finally {
              setBusy('')
            }
          },
        })
      }

      const registerWorkspace = async (mirror) => {
        if (busy) return
        setBusy('register:' + mirror.dir)
        try {
          await ensureWorkspaceId(mirror, workspaceSnapshot)
          await store.load(true)
          saveMessage(tr('已登记到工作区列表。', 'Workspace registered.'))
        } catch (error) {
          saveMessage(messageOf(error), 'error')
        } finally {
          setBusy('')
        }
      }

      const removeHost = (host) => {
        setConfirm({
          title: tr('删除机器？', 'Delete this machine?'),
          message: tr('机器凭据会从本机删除。已经创建的远程工作区仍可通过 ~/.ssh/config 连接（如果配置仍然存在）。', 'The saved credentials are removed. Existing remote workspaces can still connect through ~/.ssh/config when it still defines the host.'),
          confirmLabel: tr('删除机器', 'Delete machine'),
          danger: true,
          onConfirm: async () => {
            setConfirm(null)
            setBusy('host:' + host.id)
            try {
              await api('POST', PREFIX + '/hosts', { action: 'delete', id: host.id })
              await store.load(true)
              saveMessage(tr('已删除机器。', 'Machine removed.'))
            } catch (error) {
              saveMessage(messageOf(error), 'error')
            } finally {
              setBusy('')
            }
          },
        })
      }

      const added = (dir, remotePath, result) => {
        setPicker(null)
        if (result && result.registryError) {
          saveMessage(tr('已创建映射，但登记工作区失败：', 'Mapping created, but registering the workspace failed: ') + result.registryError, 'error')
        } else {
          saveMessage(tr('已添加远程工作区：', 'Remote workspace added: ') + (remotePath || dir))
        }
        void store.load(true)
      }

      const hostRows = store.hosts.map((host) => {
        const probe = probes[host.id] || { state: 'idle' }
        const count = store.mirrors.filter((mirror) => mirror.hostId === host.id).length
        const aliasLabel = host.sshConfigName || host.host
        const showAlias = host.useSshConfig && aliasLabel && aliasLabel !== (host.name || host.host)
        const badges = []
        if (host.useSshConfig) badges.push(tr('SSH 配置', 'ssh config'))
        if (host.backend === 'openssh') badges.push('openssh')
        if (host.hasPassword) badges.push(tr('密码', 'password'))
        if (host.useAgent) badges.push('agent')
        if (host.keyboardInteractive) badges.push('OTP')
        if (host.privateKeyPath) badges.push(tr('私钥', 'key'))
        if (host.proxy && host.proxy.host) badges.push(tr('跳板', 'jump'))
        return h('div', { key: host.id, className: 'dpr-host-row' },
          h('div', { className: 'dpr-avatar' }, monitorIcon(15), h('span', { className: 'dpr-live', 'data-state': probe.state === 'ok' ? 'ok' : probe.state === 'error' ? 'error' : probe.state === 'testing' ? 'testing' : '' })),
          h('div', { className: 'dpr-identity' },
            h('div', { className: 'dpr-identity-top' },
              h('span', { className: 'dpr-name' }, host.name || host.host),
              showAlias ? h('span', { className: 'dpr-tag' }, aliasLabel) : null,
              count > 0 ? h('span', { className: 'dpr-tag' }, count + tr(' 个工作区', ' workspaces')) : null),
            h('div', { className: 'dpr-sub' }, [host.username ? host.username + '@' : '', host.host, host.port && host.port !== 22 ? ':' + host.port : ''].join('') + (badges.length ? ' · ' + badges.join(' · ') : ''))),
          h('span', { className: 'dpr-probe', 'data-state': probe.state, title: probe.error || '' },
            probe.state === 'testing' ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } }, h('span', { className: 'dpr-spin' }), tr('测试中', 'testing'))
              : probe.state === 'ok' ? (tr('可达 · ', 'OK · ') + probe.latencyMs + ' ms')
                : probe.state === 'error' ? tr('不可达', 'unreachable')
                  : shortStamp(host.lastConnectedAt)),
          h('div', { className: 'dpr-host-actions' },
            h('button', { type: 'button', className: 'dpr-btn sm ghost', disabled: probe.state === 'testing', onClick: () => probeHost(host) }, tr('测试', 'Test')),
            h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('编辑', 'Edit'), onClick: () => setEditor(host) }, editIcon(14)),
            h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('删除', 'Delete'), onClick: () => removeHost(host) }, trashIcon(14))))
      })

      const workspaceRows = store.mirrors.map((mirror) => {
        const { workspace, rows } = sessionRowsFor(mirror, workspaceSnapshot, sessionSnapshot, store.mirrors)
        const open = expanded[mirror.dir] === true
        const shown = open ? rows : rows.slice(0, 3)
        const isBusy = busy.endsWith(mirror.dir) || busy === 'archive:' + mirror.dir
        return h('div', { key: mirror.dir, className: 'dpr-ws' },
          h('div', { className: 'dpr-ws-head' },
            h('div', { className: 'dpr-ws-icon' }, folderIcon(15)),
            h('div', { className: 'dpr-ws-main' },
              h('div', { className: 'dpr-ws-title' },
                h('span', { className: 'dpr-name', title: mirror.title || mirror.remotePath }, mirrorTitle(mirror))),
              h('div', { className: 'dpr-ws-path' },
                h('span', { className: 'dpr-tag' }, monitorIcon(9), mirror.hostName || mirror.host),
                rows.length > 0 ? h('span', { className: 'dpr-tag' }, rows.length + tr(' 个会话', ' sessions')) : null,
                h('code', { title: mirror.remotePath }, mirror.remotePath)),
              h('div', { className: 'dpr-ws-path', style: { opacity: .8 } }, h('span', null, tr('本地映射', 'local mapping')), h('code', { title: mirror.dir }, mirror.dir))),
            h('div', { className: 'dpr-ws-actions' },
              h('button', { type: 'button', className: 'dpr-btn sm primary', disabled: !!busy, onClick: () => openWorkspace(mirror) }, busy === 'open:' + mirror.dir ? tr('打开中…', 'opening…') : tr('打开', 'Open')),
              h('button', { type: 'button', className: 'dpr-btn sm', disabled: !!busy, onClick: () => newSession(mirror) }, tr('+ 会话', '+ Session')),
              h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('删除工作区', 'Delete workspace'), disabled: !!busy, onClick: () => removeWorkspace(mirror) }, trashIcon(14)))),
          mirror.registered ? null : h('div', { className: 'dpr-ws-warn' },
            alertIcon(12),
            h('span', { style: { flex: '1 1 auto' } }, tr('尚未登记到 DSH 的工作区列表。', 'Not registered in the DSH workspace list yet.')),
            h('button', { type: 'button', className: 'dpr-btn sm', disabled: !!busy, onClick: () => registerWorkspace(mirror) }, tr('登记', 'Register'))),
          h('div', { className: 'dpr-sessions' },
            rows.length === 0
              ? h('div', { className: 'dpr-session-empty' }, tr('还没有会话。', 'No sessions yet.'), h('button', { type: 'button', className: 'dpr-link', onClick: () => newSession(mirror) }, tr('新建一个', 'Start one')))
              : shown.map((session) => h('div', {
                key: session.id,
                className: 'dpr-session',
                role: 'button',
                tabIndex: 0,
                onClick: () => openSession(session.id),
                onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openSession(session.id) } },
              },
              h('span', { className: 'dpr-session-dot', 'data-running': session.running ? 'true' : 'false' }),
              h('span', { className: 'dpr-session-title' }, session.blank ? h('span', { className: 'dpr-blank' }, tr('新会话', 'New session')) : sessionTitle(session)),
              h('span', { className: 'dpr-session-time' }, relTime(session.updatedAt)),
              session.blank ? null : h('span', { className: 'dpr-session-act' },
                h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('归档', 'Archive'), onClick: (event) => { event.stopPropagation(); archiveSession(session) } }, archiveIcon(13))))),
            rows.length > 3 ? h('div', { className: 'dpr-session-more' }, h('button', { type: 'button', className: 'dpr-link', onClick: () => setExpanded((prev) => Object.assign({}, prev, { [mirror.dir]: !open })) }, open ? tr('收起', 'Show less') : tr('展开其余 ', 'Show all ') + (rows.length - 3) + tr(' 个', ' more'))) : null))
      })

      const importable = store.hosts.length === 0

      return h('div', { className: 'dpr-page' },
        h('div', { className: 'dpr-hero' },
          h('div', null,
            h('h2', null, tr('远程工作区', 'Remote workspaces')),
            h('p', null, tr('把 SSH 主机上的目录映射成 DSH 工作区。文件通过 SFTP 直达远端：没有远端 DSH、没有镜像同步，也没有 IDE。', 'Map directories on SSH hosts into DSH workspaces. Files are read and written over SFTP: no remote DSH, no mirror sync, no IDE.'))),
          h('div', { className: 'dpr-hero-actions' },
            h('button', { type: 'button', className: 'dpr-btn', onClick: () => setEditor(EMPTY_HOST) }, plusIcon(13), tr('添加机器', 'Add machine')),
            h('button', { type: 'button', className: 'dpr-btn primary', onClick: () => setPicker({ initialHostId: store.hosts.length === 1 ? store.hosts[0].id : '' }) }, plusIcon(13), tr('添加远程目录', 'Add remote directory')))),
        notice ? h('div', { className: 'dpr-notice ' + (notice.tone === 'error' ? 'error' : 'ok') },
          notice.tone === 'error' ? alertIcon(13) : checkIcon(13),
          h('span', { style: { flex: '1 1 auto', minWidth: 0 } }, notice.text),
          h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('关闭', 'Dismiss'), onClick: () => setNotice(null) }, closeIcon(12))) : null,
        h('div', { className: 'dpr-section' },
          h('div', { className: 'dpr-section-head' },
            h('strong', null, tr('机器', 'Machines')),
            h('span', { className: 'dpr-count' }, store.hosts.length),
            h('span', { className: 'dpr-spacer' }),
            store.loading ? h('span', { className: 'dpr-spin' }) : null,
            h('button', { type: 'button', className: 'dpr-btn sm ghost', onClick: () => store.load(true) }, refreshIcon(12), tr('刷新', 'Refresh'))),
          store.error ? h(Alert, null, store.error) : null,
          store.hosts.length === 0
            ? h('div', { className: 'dpr-empty' },
              monitorIcon(24),
              h('strong', null, tr('还没有机器', 'No machines yet')),
              h('p', null, tr('直接复用本机已有的 ~/.ssh/config：添加机器时可以一键导入别名，也可以新填主机与凭据。', 'Reuse your existing ~/.ssh/config: import an alias in one click, or enter a new host and credentials.')),
              h('button', { type: 'button', className: 'dpr-btn primary sm', onClick: () => setEditor(EMPTY_HOST) }, tr('添加机器', 'Add machine')))
            : h('div', { className: 'dpr-card dpr-host-list' }, hostRows)),
        h('div', { className: 'dpr-section' },
          h('div', { className: 'dpr-section-head' },
            h('strong', null, tr('工作区', 'Workspaces')),
            h('span', { className: 'dpr-count' }, store.mirrors.length),
            h('span', { className: 'dpr-spacer' }),
            h('button', { type: 'button', className: 'dpr-btn sm ghost', disabled: store.hosts.length === 0, onClick: () => setPicker({ initialHostId: '' }) }, plusIcon(12), tr('添加远程目录', 'Add directory'))),
          store.mirrors.length === 0
            ? h('div', { className: 'dpr-empty' },
              folderIcon(24),
              h('strong', null, tr('还没有远程工作区', 'No remote workspace yet')),
              h('p', null, importable
                ? tr('先添加一台机器，再选一个远端目录。', 'Add a machine first, then pick a remote directory.')
                : tr('选择一个主机上的目录，本地会创建一个同名映射并登记为工作区。', 'Pick a directory on a host; a local mapping is created and registered as a workspace.')),
              h('button', { type: 'button', className: 'dpr-btn primary sm', disabled: store.hosts.length === 0, onClick: () => setPicker({ initialHostId: store.hosts.length === 1 ? store.hosts[0].id : '' }) }, tr('添加远程目录', 'Add remote directory')))
            : h('div', { className: 'dpr-ws-list' }, workspaceRows)),
        h('details', { className: 'dpr-details' },
          h('summary', null, chevronIcon(11, 'right'), tr('它是怎么工作的', 'How it works')),
          h('ol', null,
            h('li', null, tr('远程目录在本地映射成一个空目录，DSH 因此能把它当作普通工作区。', 'The remote directory becomes an empty local mapping, so DSH can treat it as a workspace.')),
            h('li', null, tr('会话里的读写与命令由 rw_* 工具通过 SSH/SFTP 直接操作远端。', 'Sessions read, write and run commands on the host through the rw_* tools over SSH/SFTP.')),
            h('li', null, tr('本机的 read/write/bash 只会看到空映射，不会误改远端。', 'Local read/write/bash only see the empty mapping and never change the host.')))),
        editor !== null ? h(HostEditor, {
          open: true,
          value: editor,
          onClose: () => setEditor(null),
          onSaved: () => saveMessage(tr('机器已保存。', 'Machine saved.')),
        }) : null,
        picker !== null ? h(DirectoryPicker, {
          open: true,
          mode: 'standalone',
          initialHostId: picker.initialHostId || '',
          busy: false,
          onClose: () => setPicker(null),
          onPicked: added,
        }) : null,
        h(ConfirmDialog, { state: confirm, onClose: () => setConfirm(null) }))
    }

    // ── directory picker (settings + DSH's three directory-flow holes) ─────
    function DirectoryListingRows (props) {
      const { listing, onEnter, emptyText } = props
      if (listing.loading) return h('div', { className: 'dpr-browser-empty' }, h('span', { className: 'dpr-spin' }), ' ' + tr('读取中…', 'Loading…'))
      if (listing.error) return h('div', { className: 'dpr-browser-empty', style: { color: T.warn } }, listing.error)
      if (!listing.data) return h('div', { className: 'dpr-browser-empty' }, emptyText || tr('选择一个目录', 'Pick a directory'))
      const entries = listing.data.entries || []
      if (entries.length === 0) return h('div', { className: 'dpr-browser-empty' }, emptyText || tr('（没有子目录）', '(no subdirectories)'))
      return entries.map((entry) => {
        const isDir = entry.type === 'dir' || entry.type === undefined
        return h('button', {
          key: entry.path || entry.name,
          type: 'button',
          className: 'dpr-browser-row',
          disabled: !isDir,
          title: entry.path || entry.name,
          onClick: isDir ? () => onEnter(entry) : undefined,
        },
        isDir ? folderIcon(14) : h('span', { style: { width: 14, display: 'inline-block' } }),
        h('span', { className: 'dpr-row-name' }, entry.name),
        h('span', { className: 'dpr-row-meta' }, isDir ? '' : formatBytes(entry.size)))
      })
    }

    function Breadcrumbs (props) {
      const { crumbs, onJump } = props
      if (!Array.isArray(crumbs) || crumbs.length === 0) return h('span', { className: 'dpr-current' })
      return crumbs.map((crumb, index) => h('button', {
        key: (crumb.path || '') + index,
        type: 'button',
        className: 'dpr-crumb' + (index === crumbs.length - 1 ? ' last' : ''),
        title: crumb.path,
        onClick: () => onJump(crumb.path),
      }, crumb.name, index === crumbs.length - 1 ? null : '/'))
    }

    function DirectoryPicker (props) {
      const { open, mode, initialHostId, busy, onClose, onPicked } = props
      const store = useRemoteStore()
      const [tab, setTab] = React.useState('remote')
      const [hostId, setHostId] = React.useState(initialHostId || '')
      const [path, setPath] = React.useState('')
      const [home, setHome] = React.useState('')
      const [recent, setRecent] = React.useState([])
      const [suggest, setSuggest] = React.useState({ open: false, items: [], index: -1 })
      const [typing, setTyping] = React.useState(false)
      const [browse, setBrowse] = React.useState({ open: false, path: '', data: null, loading: false, error: '' })
      const [error, setError] = React.useState('')
      const [creating, setCreating] = React.useState(false)
      const [importEntries, setImportEntries] = React.useState([])
      const [localPath, setLocalPath] = React.useState('')
      const [localBrowse, setLocalBrowse] = React.useState({ open: false, path: '', data: null, loading: false, error: '' })
      const [localError, setLocalError] = React.useState('')
      const [localNativeOnly, setLocalNativeOnly] = React.useState(false)
      const inputRef = React.useRef(null)
      const seqRef = React.useRef(0)
      const closedRef = React.useRef(false)

      const selectedHost = store.hosts.find((host) => host.id === hostId) || null

      // Reset every time the dialog opens; a reopened picker must never show the
      // previous selection or a stale cache.
      React.useEffect(() => {
        if (!open) return
        closedRef.current = false
        setTab('remote')
        setPath('')
        setHome('')
        setRecent([])
        setTyping(false)
        setSuggest({ open: false, items: [], index: -1 })
        setBrowse({ open: false, path: '', data: null, loading: false, error: '' })
        setError('')
        setCreating(false)
        setLocalPath('')
        setLocalError('')
        setLocalNativeOnly(false)
        setLocalBrowse({ open: false, path: '', data: null, loading: false, error: '' })
        void store.load(true)
        setHostId((previous) => {
          if (initialHostId) return initialHostId
          if (previous && store.hosts.some((host) => host.id === previous)) return previous
          return store.hosts.length > 0 ? store.hosts[0].id : ''
        })
      }, [open, initialHostId])

      // No saved machine: offer ~/.ssh/config aliases right inside the picker.
      React.useEffect(() => {
        if (!open || store.hosts.length > 0) return undefined
        let alive = true
        api('GET', PREFIX + '/ssh-config')
          .then((data) => {
            if (!alive) return
            const aliases = Array.isArray(data.aliases) ? data.aliases : []
            setImportEntries(aliases.filter((entry) => !/^[\s\-–—_.:]+$/.test(entry.alias)))
          })
          .catch(() => { if (alive) setImportEntries([]) })
        return () => { alive = false }
      }, [open, store.hosts.length])

      // Home + recent paths for the selected machine.
      React.useEffect(() => {
        if (!open || tab !== 'remote' || hostId === '') return undefined
        let alive = true
        api('GET', PREFIX + '/browse?hostId=' + q(hostId) + '&path=')
          .then((data) => {
            if (!alive) return
            setHome(data.home || '')
            setRecent(Array.isArray(data.recent) ? data.recent : [])
            setPath((previous) => previous || data.path || data.home || '')
          })
          .catch((failure) => { if (alive) setError(browseMessage(failure)) })
        return () => { alive = false }
      }, [open, tab, hostId])

      // Debounced path completion: list the parent, keep matching directories.
      React.useEffect(() => {
        if (!open || tab !== 'remote' || hostId === '' || !typing) { setSuggest({ open: false, items: [], index: -1 }); return undefined }
        const value = path
        if (value === '' || value.endsWith('/')) { setSuggest({ open: false, items: [], index: -1 }); return undefined }
        const slash = value.lastIndexOf('/')
        const dir = slash <= 0 ? '/' : value.slice(0, slash)
        const prefix = value.slice(slash + 1)
        if (prefix === '') { setSuggest({ open: false, items: [], index: -1 }); return undefined }
        const seq = ++seqRef.current
        const timer = setTimeout(() => {
          api('GET', PREFIX + '/browse?hostId=' + q(hostId) + '&path=' + q(dir))
            .then((data) => {
              if (seq !== seqRef.current) return
              const needle = prefix.toLowerCase()
              const items = (data.entries || []).filter((entry) => entry.type === 'dir'
                && entry.name.toLowerCase().startsWith(needle)
                // An exact match is already a complete path: Enter should confirm it,
                // not accept the same segment with a trailing slash.
                && entry.name.toLowerCase() !== needle).slice(0, 8)
              setSuggest({ open: items.length > 0, items, index: items.length > 0 ? 0 : -1 })
            })
            .catch(() => { if (seq === seqRef.current) setSuggest({ open: false, items: [], index: -1 }) })
        }, 220)
        return () => clearTimeout(timer)
      }, [open, tab, hostId, path, typing])

      const loadBrowse = async (dir) => {
        setBrowse((prev) => Object.assign({}, prev, { open: true, path: dir, loading: true, error: '' }))
        setSuggest({ open: false, items: [], index: -1 })
        try {
          const data = await api('GET', PREFIX + '/browse?hostId=' + q(hostId) + '&path=' + q(dir))
          setBrowse({ open: true, path: data.path || dir, data, loading: false, error: '' })
        } catch (failure) {
          setBrowse((prev) => Object.assign({}, prev, { loading: false, error: browseMessage(failure) }))
        }
      }

      const loadLocalBrowse = async (dir) => {
        if (!services.uiWorkspace || typeof services.uiWorkspace.listDirectory !== 'function') {
          setLocalError(tr('当前宿主不支持内置目录浏览，请直接输入路径或使用系统选择器。', 'This host has no built-in directory browser; type a path or use the system picker.'))
          return
        }
        setLocalBrowse((prev) => Object.assign({}, prev, { open: true, path: dir, loading: true, error: '' }))
        try {
          const data = await services.uiWorkspace.listDirectory(dir || undefined)
          setLocalBrowse({ open: true, path: data.path || dir, data, loading: false, error: '' })
        } catch (failure) {
          const message = messageOf(failure)
          if (/directory-picker\/unavailable|browse capability|composed picker serves/i.test(message)) {
            // The Host composes the OS-native picker here, which has no listing
            // primitive: say so instead of surfacing the wire error.
            setLocalNativeOnly(true)
            setLocalBrowse({ open: false, path: '', data: null, loading: false, error: '' })
            setLocalError(tr('当前环境使用系统原生目录选择器：点「系统选择器…」，或直接输入本机路径。', 'This host uses the native folder picker: use “System picker…” or type a local path.'))
            return
          }
          setLocalBrowse((prev) => Object.assign({}, prev, { loading: false, error: message }))
        }
      }

      const pickLocalNative = async () => {
        if (!services.uiWorkspace || typeof services.uiWorkspace.pickDirectory !== 'function') {
          setLocalError(tr('当前宿主不支持系统目录选择器，请直接输入路径。', 'This host has no system directory picker; type a path instead.'))
          return
        }
        try {
          setLocalError('')
          const picked = await services.uiWorkspace.pickDirectory()
          if (picked) setLocalPath(picked)
        } catch (failure) {
          setLocalError(messageOf(failure))
        }
      }

      const requestClose = () => {
        if (closedRef.current) return
        closedRef.current = true
        if (typeof onClose === 'function') onClose()
      }

      const pickSuggestion = (index) => {
        const item = suggest.items[index]
        if (!item) return
        setPath(item.path + '/')
        setTyping(false)
        setSuggest({ open: false, items: [], index: -1 })
        if (inputRef.current) { try { inputRef.current.focus() } catch { /* gone */ } }
      }

      const confirmRemote = async () => {
        if (creating || busy) return
        const typed = String(path || '').trim()
        if (hostId === '' || typed === '') return
        const target = typed === '~'
          ? home
          : typed.startsWith('~/') ? trimSlash(home) + typed.slice(1) : typed
        if (!target.startsWith('/')) {
          setError(tr('请填写绝对路径，或使用 ~ 表示主目录。', 'Enter an absolute path, or ~ for the home directory.'))
          return
        }
        setCreating(true)
        setError('')
        try {
          const result = await api('POST', PREFIX + '/workspace', { hostId, remotePath: target })
          closedRef.current = true
          if (typeof onPicked === 'function') onPicked(result.dir, result.mirror ? result.mirror.remotePath : target, result)
        } catch (failure) {
          setError(browseMessage(failure))
          setCreating(false)
        }
      }

      const confirmLocal = () => {
        const target = String(localPath || '').trim()
        if (target === '' || busy) return
        closedRef.current = true
        if (typeof onPicked === 'function') onPicked(target)
      }

      const importAlias = async (entry) => {
        try {
          setError('')
          const data = await api('POST', PREFIX + '/hosts', {
            action: 'add',
            host: {
              name: entry.alias,
              host: entry.alias,
              sshConfigName: entry.alias,
              useSshConfig: true,
              username: entry.user || '',
              port: entry.port || 22,
              backend: 'native',
              hostKeyMode: 'accept-new',
            },
          })
          await store.load(true)
          if (data.host) setHostId(data.host.id)
        } catch (failure) {
          setError(messageOf(failure))
        }
      }

      const onPathKeyDown = (event) => {
        if (event.isComposing || event.keyCode === 229) return
        if (event.key === 'ArrowDown' && suggest.open) {
          event.preventDefault()
          setSuggest((prev) => Object.assign({}, prev, { index: (prev.index + 1) % prev.items.length }))
          return
        }
        if (event.key === 'ArrowUp' && suggest.open) {
          event.preventDefault()
          setSuggest((prev) => Object.assign({}, prev, { index: (prev.index - 1 + prev.items.length) % prev.items.length }))
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          if (suggest.open && suggest.index >= 0) pickSuggestion(suggest.index)
          else void confirmRemote()
          return
        }
        if (event.key === 'Escape' && suggest.open) {
          event.preventDefault()
          event.stopPropagation()
          setSuggest({ open: false, items: [], index: -1 })
        }
      }

      const onEscape = () => {
        if (suggest.open) { setSuggest({ open: false, items: [], index: -1 }); return true }
        if (browse.open) { setBrowse({ open: false, path: '', data: null, loading: false, error: '' }); return true }
        if (localBrowse.open) { setLocalBrowse({ open: false, path: '', data: null, loading: false, error: '' }); return true }
        return false
      }

      if (!open) return null
      const busyNow = creating || busy
      const remoteBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, flex: browse.open ? '1 1 auto' : '0 0 auto', minHeight: 0 } },
        store.hosts.length === 0
          ? h('div', { className: 'dpr-section' },
            h('div', { className: 'dpr-note' }, tr('还没有机器。可以直接导入 ~/.ssh/config 里的主机：', 'No machines yet. Import one from ~/.ssh/config:')),
            importEntries.length === 0
              ? h('div', { className: 'dpr-note' }, tr('没有读到可导入的主机。请到「设置 → 远程工作区」添加机器。', 'No importable host found. Add a machine in Settings → Remote workspaces.'))
              : h('div', { className: 'dpr-import' }, importEntries.slice(0, 8).map((entry) => h('div', { key: entry.alias, className: 'dpr-import-row' },
                h('div', { className: 'dpr-import-main' }, h('strong', null, entry.alias), h('span', null, (entry.user ? entry.user + '@' : '') + (entry.hostName || entry.alias) + (entry.port && entry.port !== 22 ? ':' + entry.port : ''))),
                h('button', { type: 'button', className: 'dpr-btn sm', onClick: () => importAlias(entry) }, tr('使用', 'Use'))))))
          : h(React.Fragment, null,
            h('div', { className: 'dpr-picker-top' },
              h('select', { className: 'dpr-select', value: hostId, onChange: (event) => { setHostId(event.target.value); setPath(''); setTyping(false) } },
                store.hosts.map((host) => h('option', { key: host.id, value: host.id }, host.name || host.host)),
                store.hosts.length === 0 ? h('option', { value: '' }, tr('选择机器', 'Choose a machine')) : null),
              selectedHost ? h('span', { className: 'dpr-note', style: { flex: '0 1 auto' } }, (selectedHost.username ? selectedHost.username + '@' : '') + selectedHost.host + ':' + selectedHost.port) : null),
            h('div', { className: 'dpr-path-row' },
              h('div', { className: 'dpr-path-wrap' },
                h('input', {
                  ref: inputRef,
                  className: 'dpr-input',
                  value: path,
                  spellCheck: false,
                  autoComplete: 'off',
                  'data-autofocus': true,
                  placeholder: tr('远端目录，例如 /home/orion/project', 'Remote directory, e.g. /home/orion/project'),
                  onChange: (event) => { setPath(event.target.value); setTyping(true); setError('') },
                  onKeyDown: onPathKeyDown,
                  onBlur: () => setTimeout(() => setSuggest({ open: false, items: [], index: -1 }), 120),
                }),
                suggest.open ? h('div', { className: 'dpr-suggest', role: 'listbox' }, suggest.items.map((entry, index) => h('button', {
                  key: entry.path,
                  type: 'button',
                  role: 'option',
                  'aria-selected': index === suggest.index,
                  className: 'dpr-suggest-row',
                  onMouseDown: (event) => { event.preventDefault(); event.stopPropagation() },
                  onMouseEnter: () => setSuggest((prev) => Object.assign({}, prev, { index })),
                  onClick: () => pickSuggestion(index),
                }, folderIcon(12), h('span', null, entry.name)))) : null),
              h('button', { type: 'button', className: 'dpr-btn', disabled: hostId === '', onClick: () => { setTyping(false); void loadBrowse(browse.open ? browse.path : (path || home || '/')) } }, browse.open ? tr('收起浏览', 'Hide browser') : tr('浏览…', 'Browse…')),
              h('button', { type: 'button', className: 'dpr-btn ghost', disabled: hostId === '' || home === '', title: home, onClick: () => { setPath(home || ''); setTyping(false); if (inputRef.current) inputRef.current.focus() } }, '~')),
            recent.length > 0 ? h('div', { className: 'dpr-chips' }, h('span', null, tr('最近：', 'Recent:')),
              recent.slice(0, 5).map((item) => h('button', { key: item, type: 'button', className: 'dpr-chip', title: item, onClick: () => { setPath(item); setTyping(false) } }, item))) : null),
        browse.open ? h('div', { className: 'dpr-browser' },
          h('div', { className: 'dpr-browser-bar' },
            h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('上一级', 'Up'), disabled: browse.path === '/' || browse.loading, onClick: () => {
              const parent = browse.path.replace(/\/+$/, '')
              const next = parent.slice(0, parent.lastIndexOf('/')) || '/'
              void loadBrowse(next)
            } }, chevronIcon(13, 'up')),
            h('div', { className: 'dpr-crumbs' }, Breadcrumbs({ crumbs: breadcrumbFor(home, browse.data ? browse.data.path : browse.path), onJump: (next) => { void loadBrowse(next) } })),
            h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('刷新', 'Refresh'), onClick: () => { void loadBrowse(browse.data ? browse.data.path : browse.path) } }, refreshIcon(12))),
          h('div', { className: 'dpr-browser-list' }, DirectoryListingRows({
            listing: { loading: browse.loading, error: browse.error, data: browse.data },
            onEnter: (entry) => { void loadBrowse(entry.path) },
            emptyText: tr('（空目录）', '(empty directory)'),
          })),
          h('div', { className: 'dpr-browser-foot' },
            h('span', { className: 'dpr-current', title: browse.data ? browse.data.path : browse.path }, browse.data ? browse.data.path : browse.path),
            h('button', { type: 'button', className: 'dpr-btn sm primary', disabled: !browse.data, onClick: () => { setPath(browse.path); setBrowse({ open: false, path: '', data: null, loading: false, error: '' }); if (inputRef.current) inputRef.current.focus() } }, tr('选用此目录', 'Use this folder')))) : null,
        error ? h(Alert, null, error) : null)

      const localBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, flex: localBrowse.open ? '1 1 auto' : '0 0 auto', minHeight: 0 } },
        h('div', { className: 'dpr-path-row' },
          h('input', {
            className: 'dpr-input',
            value: localPath,
            spellCheck: false,
            'data-autofocus': true,
            placeholder: tr('本机目录，例如 /Users/me/project', 'Local directory, e.g. /Users/me/project'),
            onChange: (event) => { setLocalPath(event.target.value); setLocalError('') },
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); confirmLocal() } },
          }),
          h('button', { type: 'button', className: 'dpr-btn', onClick: pickLocalNative }, tr('系统选择器…', 'System picker…')),
          localNativeOnly ? null : h('button', { type: 'button', className: 'dpr-btn ghost', onClick: () => { if (localBrowse.open) setLocalBrowse({ open: false, path: '', data: null, loading: false, error: '' }); else void loadLocalBrowse(localPath || undefined) } }, localBrowse.open ? tr('收起浏览', 'Hide browser') : tr('内置浏览', 'Browse'))),
        localBrowse.open ? h('div', { className: 'dpr-browser' },
          h('div', { className: 'dpr-browser-bar' },
            h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('上一级', 'Up'), disabled: !localBrowse.data || localBrowse.loading, onClick: () => {
              const parent = String(localBrowse.path || '').replace(/\/+$/, '')
              const next = parent.slice(0, parent.lastIndexOf('/')) || '/'
              void loadLocalBrowse(next)
            } }, chevronIcon(13, 'up')),
            h('div', { className: 'dpr-crumbs' }, Breadcrumbs({ crumbs: localBrowse.data ? localBrowse.data.crumbs : [], onJump: (next) => { void loadLocalBrowse(next) } })),
            h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('刷新', 'Refresh'), onClick: () => { void loadLocalBrowse(localBrowse.data ? localBrowse.data.path : localBrowse.path) } }, refreshIcon(12))),
          h('div', { className: 'dpr-browser-list' }, DirectoryListingRows({
            listing: { loading: localBrowse.loading, error: localBrowse.error, data: localBrowse.data },
            onEnter: (entry) => { void loadLocalBrowse(entry.path) },
          })),
          h('div', { className: 'dpr-browser-foot' },
            h('span', { className: 'dpr-current', title: localBrowse.data ? localBrowse.data.path : localBrowse.path }, localBrowse.data ? localBrowse.data.path : localBrowse.path),
            h('button', { type: 'button', className: 'dpr-btn sm primary', disabled: !localBrowse.data, onClick: () => { setLocalPath(localBrowse.data.path); setLocalBrowse({ open: false, path: '', data: null, loading: false, error: '' }) } }, tr('选用此目录', 'Use this folder')))) : null,
        localNativeOnly
          ? h('div', { className: 'dpr-inline-note' }, alertIcon(13), h('span', { style: { flex: '1 1 auto', minWidth: 0 } }, localError))
          : localError ? h(Alert, null, localError) : null,
        h('div', { className: 'dpr-note' }, tr('本机目录会直接作为普通工作区打开，不经过 SSH。', 'A local directory opens as a normal workspace; nothing goes over SSH.')))

      const title = mode === 'flow' ? tr('选择工作区目录', 'Choose a workspace folder') : tr('添加远程目录', 'Add a remote directory')
      const subtitle = tab === 'remote'
        ? tr('远端文件通过 SFTP 访问，本地只保留一个路径映射。', 'Remote files are reached over SFTP; only a path mapping is kept locally.')
        : tr('也可以在这个对话框里打开一个普通本地目录。', 'You can also open an ordinary local directory here.')

      return h(ModalShell, {
        open,
        title,
        subtitle,
        icon: tab === 'remote' ? monitorIcon(15) : folderIcon(15),
        widthClass: 'wide' + (browse.open || localBrowse.open ? ' tall' : ''),
        onClose: requestClose,
        onEscape,
        footer: [
          h('span', { key: 'info', className: 'dpr-foot-info' }, tab === 'remote' ? (path || '') : (localPath || '')),
          h('button', { key: 'cancel', type: 'button', className: 'dpr-btn', onClick: requestClose }, tr('取消', 'Cancel')),
          tab === 'remote'
            ? h('button', { key: 'ok', type: 'button', className: 'dpr-btn primary', disabled: busyNow || hostId === '' || path === '', onClick: confirmRemote }, creating ? tr('创建中…', 'Creating…') : tr('设为远程工作区', 'Set as remote workspace'))
            : h('button', { key: 'ok', type: 'button', className: 'dpr-btn primary', disabled: busy === true || localPath === '', onClick: confirmLocal }, tr('使用此目录', 'Use this folder')),
        ],
      },
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, flex: '1 1 auto', overflow: 'hidden' } },
        h('div', { className: 'dpr-picker-tabs' },
          h('div', { className: 'dpr-tabs', role: 'tablist' },
            h('button', { type: 'button', role: 'tab', className: 'dpr-tab', 'aria-selected': tab === 'local', onClick: () => { setTab('local'); setError(''); setSuggest({ open: false, items: [], index: -1 }); setBrowse({ open: false, path: '', data: null, loading: false, error: '' }) } }, tr('本机', 'Local')),
            h('button', { type: 'button', role: 'tab', className: 'dpr-tab', 'aria-selected': tab === 'remote', onClick: () => { setTab('remote'); setError(''); setLocalError(''); setLocalBrowse({ open: false, path: '', data: null, loading: false, error: '' }) } }, tr('远程', 'Remote')))),
        tab === 'remote' ? remoteBody : localBody))
    }

    function breadcrumbFor (home, dir) {
      const value = trimSlash(dir)
      const base = trimSlash(home || '/')
      if (base !== '/' && (value === base || value.startsWith(base + '/'))) {
        const rest = value === base ? '' : value.slice(base.length + 1)
        const crumbs = [{ name: '~', path: base }]
        let current = base
        if (rest !== '') {
          for (const segment of rest.split('/')) {
            current = current + '/' + segment
            crumbs.push({ name: segment, path: current })
          }
        }
        return crumbs
      }
      const crumbs = [{ name: '/', path: '/' }]
      let current = ''
      for (const segment of value.split('/').filter(Boolean)) {
        current = current + '/' + segment
        crumbs.push({ name: segment, path: current })
      }
      return crumbs
    }

    // ── session row decorations (native sidebar + conversation header) ─────
    function useMirrorForSession (props) {
      const store = useRemoteStore()
      const cwd = typeof props.useSessions === 'function'
        ? props.useSessions((value) => (props.sessionId && value.byId ? (value.byId[props.sessionId] || {}).cwd : undefined))
        : undefined
      return { store, mirror: mirrorForCwd(cwd, store.mirrors) }
    }

    function RemoteSessionMark (props) {
      const { mirror } = useMirrorForSession(props)
      if (!mirror) return null
      return h('span', {
        className: 'dpr-mark',
        title: tr('远程会话 · ', 'Remote session · ') + (mirror.username ? mirror.username + '@' : '') + mirror.host + ':' + mirror.remotePath,
      }, monitorIcon(11))
    }

    function RemoteSessionHover (props) {
      const { mirror } = useMirrorForSession(props)
      if (!mirror) return null
      return h('div', { className: 'dpr-hover' },
        h('div', { className: 'dpr-hover-row' }, h('span', { className: 'dpr-hover-k' }, tr('远程', 'Remote')), h('span', { className: 'dpr-hover-v' }, (mirror.username ? mirror.username + '@' : '') + mirror.host + ':' + mirror.port)),
        h('div', { className: 'dpr-hover-row' }, h('span', { className: 'dpr-hover-k' }, tr('目录', 'Folder')), h('span', { className: 'dpr-hover-v', title: mirror.remotePath }, mirror.remotePath)))
    }

    function RemoteSessionChip (props) {
      const { mirror } = useMirrorForSession(props)
      if (!mirror) return null
      return h('span', { className: 'dpr-chip-remote', title: (mirror.username ? mirror.username + '@' : '') + mirror.host + ':' + mirror.remotePath },
        monitorIcon(11),
        h('span', null, mirror.hostName || mirror.host))
    }

    // ── registration ───────────────────────────────────────────────────────
    function DirectoryFlow (props) {
      return h(DirectoryPicker, {
        open: props.open === true,
        mode: 'flow',
        initialHostId: props.initialHostId || '',
        busy: props.busy === true,
        onClose: () => { if (typeof props.onCancel === 'function') props.onCancel() },
        onPicked: (path, remotePath) => { if (typeof props.onPicked === 'function') props.onPicked(path, remotePath) },
      })
    }

    function apply (ctx) {
      if (typeof window === 'undefined') return
      ensureCss()
      try { watchPrimaryInk(ctx) } catch { /* styles still work with the CSS fallback */ }
      const slots = ctx.get('slots')
      if (!slots) return

      // Optional client services: the page still renders without them, with the
      // actions that need them disabled.
      try {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['uiWorkspace'], (inner) => {
            services.uiWorkspace = inner.get('uiWorkspace') || null
            inner.effect(() => () => { services.uiWorkspace = null }, 'dsh-plugin-remote.ui-workspace')
          })
          ctx.inject(['workspaces', 'sessions'], (inner) => {
            services.workspaces = inner.get('workspaces') || null
            services.sessions = inner.get('sessions') || null
            inner.effect(() => () => { services.workspaces = null; services.sessions = null }, 'dsh-plugin-remote.workspace-services')
          })
        }
      } catch { /* minimal embedding */ }

      // Keep the mapping cache warm for the sidebar marks; the settings page
      // refreshes it more aggressively while it is visible.
      const refresh = () => { void remoteStore.load(true) }
      void remoteStore.load(true)
      const timer = setInterval(() => { void remoteStore.load() }, 60000)
      window.addEventListener('focus', refresh)
      ctx.effect(() => () => {
        clearInterval(timer)
        window.removeEventListener('focus', refresh)
      }, 'dsh-plugin-remote.remote-store')

      slots.inject('settings.section', () => slots.register({
        name: 'settings.section',
        id: NAME,
        order: 40,
        label: () => tr('远程工作区', 'Remote workspaces'),
      }, (props) => h(RemoteWorkspacesPage, props)))
      slots.inject('settings.section.icon', () => slots.register({
        name: 'settings.section.icon',
        id: NAME,
      }, (props) => h('span', { style: { display: 'inline-flex', color: 'inherit' } }, monitorIcon(props.size || 16))))

      for (const slot of ['conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow']) {
        slots.inject(slot, () => slots.register({ name: slot, id: NAME + '-picker', priority: -100 }, DirectoryFlow))
      }

      // Session-row decorations: one 16px cell (leading), one hover-card
      // section, one header chip. All three resolve "is this session remote?"
      // from the mirror list and the session's cwd.
      slots.inject('sidebar.session.row.leading', () => slots.register({
        name: 'sidebar.session.row.leading',
        id: NAME + '-mark',
        order: 5,
      }, RemoteSessionMark))
      slots.inject('sidebar.session.row.hover', () => slots.register({
        name: 'sidebar.session.row.hover',
        id: NAME + '-hover',
        order: 5,
      }, RemoteSessionHover))
      slots.inject('conversation.session.header.utilities', () => slots.register({
        name: 'conversation.session.header.utilities',
        id: NAME + '-chip',
        order: 15,
      }, RemoteSessionChip))
    }

    exports.name = NAME
    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
