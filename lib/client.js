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
      '.dpr-crumbs{display:flex;align-items:center;gap:0;min-width:0;height:24px;overflow:auto;flex:1 1 auto;scrollbar-width:none}',
      '.dpr-crumbs::-webkit-scrollbar{display:none}',
      '.dpr-crumb{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 5px;border:0;border-radius:5px;background:transparent;color:' + T.muted + ';font:inherit;font-size:11px;line-height:1;cursor:pointer;white-space:nowrap}',
      '.dpr-crumb svg{display:block;flex:none;margin-top:2px}',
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
      /* remote file browser + ports views (their own box-sizing: not inside .dpr-page) */
      '.dpr-fv,.dpr-fv *,.dpr-pv,.dpr-pv *{box-sizing:border-box}',
      /* remote file browser view */
      // The chat composer belongs to the 对话/轨迹 views. Hide it while one of
      // this plugin's read-only views owns the conversation body; switching back
      // unmounts the view and the composer returns.
      '[data-conversation-scroll]:has(.dpr-fv) [data-composer-seat],[data-conversation-scroll]:has(.dpr-pv) [data-composer-seat]{display:none!important}',
      '.dpr-fv{display:flex;flex-direction:column;gap:10px;min-width:0;min-height:0;width:100%;max-width:100%;padding:4px 16px 14px}',
      // One toolbar row. Typography is deliberately flat: labels are 12px,
      // secondary information (size / state) drops to 11px, and every control
      // shares a 24px height so nothing in the row out-weighs anything else.
      '.dpr-fv-head{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:nowrap;overflow:hidden;font-size:12px;line-height:1.4}',
      '.dpr-fv-head .dpr-btn,.dpr-fv-head .dpr-icon-btn{flex:none}',
      '.dpr-fv-head .dpr-btn.sm{height:24px;padding:0 9px;font-size:12px}',
      '.dpr-fv-head .dpr-icon-btn{width:24px;height:24px}',
      '.dpr-fv-head .dpr-crumb{height:24px;font-size:12px}',
      '.dpr-fv-host{flex:none;display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:999px;border:1px solid ' + T.border + ';background:color-mix(in srgb, ' + T.label + ' 5%, transparent);font-size:12px;font-weight:500;color:' + T.secondary + ';max-width:300px;min-width:0}',
      '.dpr-fv-host span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // The breadcrumb shares the toolbar row: it takes the slack and scrolls
      // horizontally instead of wrapping the buttons onto a second line.
      '.dpr-fv-head .dpr-crumbs{flex:1 1 auto;min-width:0;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}',
      '.dpr-fv-head .dpr-crumbs::-webkit-scrollbar{display:none}',
      // Open file: badge + name + state, then its own actions, on the same row.
      '.dpr-fv-file{flex:0 1 auto;display:flex;align-items:baseline;gap:8px;min-width:0;margin-left:2px;padding-left:10px;border-left:1px solid ' + T.border + '}',
      '.dpr-fv-file .dpr-fbadge{align-self:center;height:16px;min-width:24px;font-size:9px}',
      '.dpr-fv-name{max-width:min(22vw,220px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:600}',
      '.dpr-fv-meta{max-width:min(28vw,280px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:' + T.muted + ';font-variant-numeric:tabular-nums}',
      '.dpr-fv-meta.warn{color:' + T.warn + '}',
      '.dpr-fv-actions{display:flex;align-items:center;gap:2px;flex:none;margin-left:2px}',
      '.dpr-fv-actions .dpr-save{font-weight:600}',
      '.dpr-fv-body{display:grid;grid-template-columns:minmax(248px,318px) minmax(0,1fr);grid-template-rows:minmax(0,1fr);gap:10px;min-width:0;min-height:0;flex:1 1 auto}',
      '.dpr-fcol{display:flex;flex-direction:column;min-width:0;min-height:0;border:1px solid ' + T.border + ';border-radius:12px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.10));overflow:hidden}',
      '.dpr-fcol.tall{height:auto;flex:1 1 auto}',
      '.dpr-flist{flex:1 1 auto;min-height:0;overflow:auto;padding:4px;overscroll-behavior:contain}',
      '.dpr-frow{display:flex;align-items:center;gap:8px;width:100%;min-height:28px;padding:2px 7px;border:0;border-radius:7px;background:transparent;color:' + T.label + ';font:inherit;font-size:12px;text-align:left;cursor:pointer;min-width:0;transition:background .1s ease}',
      '.dpr-frow:hover{background:' + T.hover + '}',
      '.dpr-frow[aria-selected="true"]{background:color-mix(in srgb, ' + T.link + ' 13%, transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb, ' + T.link + ' 32%, transparent)}',
      '.dpr-frow:focus-visible{outline:2px solid color-mix(in srgb, ' + T.link + ' 55%, transparent);outline-offset:-1px}',
      '.dpr-frow .dpr-fname{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-frow .dpr-fmeta{flex:none;font-size:11px;color:' + T.muted + ';font-variant-numeric:tabular-nums}',
      '.dpr-frow.quiet .dpr-fname{color:' + T.secondary + '}',
      '.dpr-fdir{flex:none;display:inline-flex;color:color-mix(in srgb, ' + T.warn + ' 82%, ' + T.label + ')}',
      // File-type tints: one variable per family, darker on light surfaces and
      // brighter on dark ones, so the 3-letter tag stays legible in both themes.
      '.dpr-fbadge{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:15px;padding:0 3px;border-radius:4px;font-size:8.5px;line-height:1;font-weight:700;letter-spacing:.03em;font-family:' + T.mono + ';color:var(--dpr-fb,#6b7280);background:color-mix(in srgb, var(--dpr-fb,#6b7280) 14%, transparent)}',
      '.dpr-fbadge.code{--dpr-fb:#2563eb}',
      '.dpr-fbadge.lang{--dpr-fb:#b45309}',
      '.dpr-fbadge.cfg{--dpr-fb:#15803d}',
      '.dpr-fbadge.doc{--dpr-fb:#7c3aed}',
      '.dpr-fbadge.img{--dpr-fb:#be185d}',
      '.dpr-fbadge.shell{--dpr-fb:#0f766e}',
      '.dpr-fbadge.web{--dpr-fb:#c2410c}',
      '.dpr-fbadge.data{--dpr-fb:#1d4ed8}',
      'body[data-ds-dark-theme] .dpr-fbadge.code{--dpr-fb:#6cb6ff}',
      'body[data-ds-dark-theme] .dpr-fbadge.lang{--dpr-fb:#e2b15a}',
      'body[data-ds-dark-theme] .dpr-fbadge.cfg{--dpr-fb:#8bd49c}',
      'body[data-ds-dark-theme] .dpr-fbadge.doc{--dpr-fb:#b9a3f0}',
      'body[data-ds-dark-theme] .dpr-fbadge.img{--dpr-fb:#e08cb0}',
      'body[data-ds-dark-theme] .dpr-fbadge.shell{--dpr-fb:#7fd1c1}',
      'body[data-ds-dark-theme] .dpr-fbadge.web{--dpr-fb:#f0916b}',
      'body[data-ds-dark-theme] .dpr-fbadge.data{--dpr-fb:#8fb8e8}',
      '.dpr-ffoot{display:flex;align-items:center;gap:8px;padding:5px 8px;border-top:1px solid ' + T.border + ';flex:none;min-width:0;font-size:11px;color:' + T.muted + ';font-variant-numeric:tabular-nums}',
      '.dpr-fp{display:flex;flex-direction:column;min-width:0;min-height:0;border:1px solid ' + T.border + ';border-radius:12px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.10));overflow:hidden}',
      '.dpr-fp.tall{height:auto;flex:1 1 auto}',
      '.dpr-fp-body{flex:1 1 auto;min-height:0;overflow:auto;position:relative;overscroll-behavior:contain}',
      '.dpr-code{margin:0;padding:7px 0;font-family:' + T.mono + ';font-size:11.5px;line-height:1.6;tab-size:2;color:#f8f8f2;background:#272822;border-radius:8px}',
      '.dpr-editor:focus-within{box-shadow:inset 0 0 0 1px rgba(166,226,46,.35)}',
      '.dpr-editor-input::selection{background:rgba(102,217,239,.28);color:transparent}',
      '.dpr-editor-line,.dpr-editor-ln{min-height:18px}',
      '.dpr-code-line{display:flex;gap:10px;padding-right:12px;white-space:pre-wrap;word-break:break-word}',
      '.dpr-code-line:hover{background:color-mix(in srgb, ' + T.label + ' 4%, transparent)}',
      '.dpr-ln{flex:none;width:42px;padding-left:8px;text-align:right;color:#75715e;opacity:1;user-select:none;font-variant-numeric:tabular-nums}',
      '.dpr-tok-com{color:#75715e;font-style:italic}',
      '.dpr-tok-str{color:#e6db74}',
      '.dpr-tok-num{color:#ae81ff}',
      '.dpr-tok-kw{color:#f92672}',
      '.dpr-tok-fn{color:#a6e22e}',
      '.dpr-tok-type{color:#66d9ef}',
      '.dpr-tok-op{color:#f92672}',
      '.dpr-tok-tag{color:#f92672}',
      '.dpr-tok-attr{color:#a6e22e}',
      '.dpr-src{flex:1 1 auto;min-width:0;white-space:pre-wrap;word-break:break-word}',
      '.dpr-fp-img{display:flex;align-items:center;justify-content:center;height:100%;min-height:200px;padding:16px;background-image:repeating-conic-gradient(color-mix(in srgb, ' + T.label + ' 5%, transparent) 0% 25%, transparent 0% 50%);background-size:18px 18px;background-position:0 0}',
      '.dpr-fp-img img{max-width:100%;max-height:100%;object-fit:contain;border-radius:8px;box-shadow:0 10px 28px rgba(0,0,0,.22);background:var(--dsw-alias-bg-layer-2,#fff)}',
      '.dpr-fp-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;height:100%;min-height:240px;padding:22px;text-align:center;color:' + T.muted + ';font-size:12px;line-height:1.6}',
      '.dpr-fp-empty strong{color:' + T.secondary + ';font-size:12.5px;font-weight:600}',
      '.dpr-fp-notice{display:flex;align-items:flex-start;gap:8px;margin:12px;padding:10px;border-radius:9px;border:1px solid ' + T.border + ';background:color-mix(in srgb, ' + T.label + ' 4%, transparent);font-size:12px;color:' + T.secondary + ';line-height:1.55}',
      '.dpr-skel{display:flex;flex-direction:column;gap:9px;padding:10px}',
      '.dpr-skelline{height:9px;border-radius:5px;background:linear-gradient(90deg,color-mix(in srgb, ' + T.label + ' 6%, transparent) 25%,color-mix(in srgb, ' + T.label + ' 13%, transparent) 37%,color-mix(in srgb, ' + T.label + ' 6%, transparent) 63%);background-size:200% 100%;animation:dpr-shimmer 1.4s ease-in-out infinite}',
      '.dpr-nomirror{display:flex;flex-direction:column;align-items:center;gap:10px;padding:34px 22px;margin:auto;max-width:760px;width:100%;text-align:center;border:1px dashed ' + T.border + ';border-radius:14px;color:' + T.muted + ';min-height:250px;justify-content:center}',
      '.dpr-nomirror strong{color:' + T.label + ';font-size:13.5px;font-weight:650}',
      '.dpr-nomirror p{margin:0;font-size:12px;line-height:1.65;max-width:44em}',
      '.dpr-nomirror .dpr-nm-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:2px}',
      /* port forwards view */
      '.dpr-pv{display:flex;flex-direction:column;gap:10px;min-width:0;width:100%;max-width:100%;padding:4px 16px 14px}',
      '.dpr-pv-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}',
      '.dpr-pv-head .dpr-spacer{flex:1 1 auto;min-width:4px}',
      '.dpr-pv-head .dpr-btn,.dpr-pv-head .dpr-icon-btn{flex:none}',
      '.dpr-pbody:empty{min-height:120px}',
      '.dpr-pv-host{display:inline-flex;align-items:center;gap:6px;min-width:0}',
      '.dpr-pv-host .dpr-select{width:auto;min-width:170px;max-width:280px;height:27px;font-size:12px}',
      '.dpr-ptable{display:flex;flex-direction:column;border:1px solid ' + T.border + ';border-radius:12px;overflow:hidden;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.10));min-width:0}',
      '.dpr-phead,.dpr-prow{display:grid;grid-template-columns:minmax(62px,74px) minmax(150px,1.1fr) minmax(150px,1.1fr) minmax(104px,.55fr) 96px;gap:10px;align-items:center;min-width:0}',
      '.dpr-phead{flex:none;padding:7px 12px;border-bottom:1px solid ' + T.border + ';font-size:10px;letter-spacing:.05em;text-transform:uppercase;color:' + T.muted + ';font-weight:600;background:color-mix(in srgb, ' + T.label + ' 3%, transparent)}',
      '.dpr-pbody{flex:1 1 auto;min-height:0;overflow:auto;max-height:clamp(150px,calc(100dvh - 500px),460px);overscroll-behavior:contain}',
      '.dpr-prow{padding:7px 12px;border-bottom:1px solid color-mix(in srgb, ' + T.border + ' 60%, transparent);min-width:0;transition:background .1s ease}',
      '.dpr-prow:last-child{border-bottom:0}',
      '.dpr-prow:hover{background:' + T.hover + '}',
      '.dpr-prow[data-busy="true"]{opacity:.6}',
      '.dpr-pport{display:flex;align-items:center;gap:6px;font-family:' + T.mono + ';font-size:12.5px;font-variant-numeric:tabular-nums;min-width:0}',
      '.dpr-pport .dpr-pdot{flex:none;width:6px;height:6px;border-radius:50%;background:' + T.muted + '}',
      '.dpr-pport[data-live="true"] .dpr-pdot{background:' + T.ok + ';box-shadow:0 0 0 3px color-mix(in srgb, ' + T.ok + ' 20%, transparent)}',
      '.dpr-paddr{display:inline-flex;align-items:center;gap:5px;border:0;background:none;padding:0;color:' + T.link + ';font-family:' + T.mono + ';font-size:11.5px;cursor:pointer;max-width:100%;min-width:0;text-align:left}',
      '.dpr-paddr span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-paddr:hover span{text-decoration:underline}',
      '.dpr-ptarget{font-family:' + T.mono + ';font-size:11px;color:' + T.secondary + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}',
      '.dpr-porigin{display:flex;align-items:center;gap:6px;font-size:11px;color:' + T.muted + ';min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-pconn{display:inline-flex;align-items:center;gap:3px;font-size:10px;color:' + T.ok + ';border:1px solid color-mix(in srgb, ' + T.ok + ' 35%, transparent);border-radius:999px;padding:0 6px;line-height:15px;font-variant-numeric:tabular-nums}',
      '.dpr-pill{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:999px;font-size:10.5px;border:1px solid;white-space:nowrap;line-height:1}',
      '.dpr-pill.running{color:' + T.ok + ';border-color:color-mix(in srgb, ' + T.ok + ' 42%, transparent);background:color-mix(in srgb, ' + T.ok + ' 10%, transparent)}',
      '.dpr-pill.stopped{color:' + T.muted + ';border-color:' + T.border + ';background:transparent}',
      '.dpr-pill.error{color:' + T.danger + ';border-color:color-mix(in srgb, ' + T.danger + ' 42%, transparent);background:color-mix(in srgb, ' + T.danger + ' 8%, transparent)}',
      '.dpr-pill.starting{color:' + T.warn + ';border-color:color-mix(in srgb, ' + T.warn + ' 42%, transparent);background:color-mix(in srgb, ' + T.warn + ' 8%, transparent)}',
      '.dpr-pact{display:flex;align-items:center;gap:1px;justify-content:flex-end;flex:none}',
      '.dpr-pdetect{border:1px solid ' + T.border + ';border-radius:12px;padding:7px 8px;display:flex;flex-direction:column;gap:2px;min-width:0;max-height:188px;overflow:auto;overscroll-behavior:contain}',
      '.dpr-pdetect-head{display:flex;align-items:center;gap:7px;padding:1px 4px 4px;font-size:11.5px;color:' + T.secondary + '}',
      '.dpr-pdetect-head .dpr-spacer{flex:1 1 auto}',
      '.dpr-pdetect-row{display:flex;align-items:center;gap:8px;padding:3px 5px;border-radius:7px;min-width:0}',
      '.dpr-pdetect-row:hover{background:' + T.hover + '}',
      '.dpr-pdetect-row .dpr-dport{font-family:' + T.mono + ';font-size:12px;min-width:4.2em;font-variant-numeric:tabular-nums}',
      '.dpr-pdetect-row .dpr-dproc{flex:1 1 auto;min-width:0;font-size:11.5px;color:' + T.muted + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpr-pfoot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;color:' + T.muted + ';line-height:1.5}',
      // A narrow window keeps the row intact by dropping the file's size/state
      // text first (errors stay visible), then trimming the file name.
      '@media (max-width:1080px){.dpr-fv-meta{display:none}.dpr-fv-meta.warn{display:inline-flex;max-width:200px}}',
      '@media (max-width:960px){.dpr-fv-body{grid-template-columns:1fr;grid-template-rows:minmax(190px,38vh) minmax(220px,1fr)}.dpr-fcol.tall,.dpr-fp.tall{height:auto;min-height:0}.dpr-fv-name{max-width:120px}.dpr-phead,.dpr-prow{grid-template-columns:56px minmax(100px,1fr) minmax(96px,1fr) 82px 76px;gap:6px}}',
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
        case 'not-remote': return tr('不是远程工作区目录。', 'Not a remote workspace directory.')
        case 'not-file': return tr('不是常规文件：', 'Not a regular file: ') + (error.path || '')
        case 'is-directory': return tr('这是一个目录，不是文件。', 'That is a directory, not a file.')
        case 'too-large': return tr('文件过大，无法预览。', 'The file is too large to preview.')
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

    /** The spelling DSH gave this mirror after realpath (fallback: the mirror). */
    function mirrorBase (mirror) {
      return String((mirror && (mirror.realDir || mirror.dir)) || '')
    }

    function mirrorForCwd (cwd, mirrors) {
      if (!cwd) return null
      let best = null
      let bestLength = -1
      for (const mirror of mirrors || []) {
        const base = mirrorBase(mirror)
        if (!isUnderPath(cwd, base)) continue
        if (base.length > bestLength) { best = mirror; bestLength = base.length }
      }
      return best
    }

    function utf8Length (value) {
      const text = String(value === undefined || value === null ? '' : value)
      try { return new TextEncoder().encode(text).length } catch { return encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, 'x').length }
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
    function homeIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M2 7.4 8 2.4l6 5M3.7 6.7v6.7h8.6V6.7M6.6 13.4V9.9h2.8v3.5' })])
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
    const services = { uiWorkspace: null, workspaces: null, sessions: null, webTerminals: null }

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

    // ── remote views: file browser + port forwards ─────────────────────────
    // Both views are 'conversation.view' entries, so they sit next to 对话 /
    // 轨迹 / 统计 as tabs. Each resolves the current Session's remote mirror
    // through the Session cwd: the file browser reads that host over SFTP, the
    // Ports view forwards ports on the same machine (or any machine, when the
    // Session itself is local).

    const FILE_TAGS = {
      js: 'JS', mjs: 'JS', cjs: 'JS', jsx: 'JSX', ts: 'TS', tsx: 'TSX', mts: 'TS', cts: 'TS',
      py: 'PY', go: 'GO', rs: 'RS', java: 'JV', kt: 'KT', c: 'C', h: 'H', cc: 'C+', cpp: 'C+', hpp: 'H+', cs: 'C#',
      rb: 'RB', php: 'PHP', swift: 'SW', sh: 'SH', bash: 'SH', zsh: 'SH', fish: 'SH', ps1: 'PS1',
      json: '{}', jsonc: '{}', yml: 'YML', yaml: 'YML', toml: 'TML', ini: 'INI', env: 'ENV', conf: 'CNF',
      md: 'MD', mdx: 'MD', txt: 'TXT', rst: 'RST',
      html: 'HTM', htm: 'HTM', css: 'CSS', scss: 'SCS', less: 'LES', vue: 'VUE', svelte: 'SVT',
      sql: 'SQL', graphql: 'GQL', gql: 'GQL', proto: 'PRO',
      png: 'IMG', jpg: 'IMG', jpeg: 'IMG', gif: 'IMG', webp: 'IMG', svg: 'SVG', ico: 'IMG', avif: 'IMG', bmp: 'IMG',
      pdf: 'PDF', zip: 'ZIP', gz: 'GZ', tar: 'TAR', tgz: 'TGZ', jar: 'JAR', lock: 'LCK', log: 'LOG',
      csproj: 'CSP', sln: 'SLN', gradle: 'GRD', mod: 'MOD', sum: 'SUM', dockerfile: 'DOC', makefile: 'MK',
      dockerignore: 'DOC', gitignore: 'GIT', gitattributes: 'GIT', editorconfig: 'EDT', npmrc: 'NPM', nvmrc: 'NVM',
    }

    function extensionOf (name) {
      const lowered = String(name || '').toLowerCase()
      const dot = lowered.lastIndexOf('.')
      if (dot > 0) return lowered.slice(dot + 1)
      // A dotfile's "extension" is its name: .dockerignore reads as DOC, not .DO.
      return dot === 0 ? lowered.slice(1) : lowered
    }

    function fileClassOf (name) {
      const ext = extensionOf(name)
      if (/^(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte)$/.test(ext)) return 'code'
      if (/^(py|go|rs|rb|php|java|kt|swift|c|h|cc|cpp|hpp|cs)$/.test(ext)) return 'lang'
      if (/^(json|jsonc|yml|yaml|toml|ini|env|conf|cfg|lock|csproj|sln|gradle|mod|sum|dockerignore|gitignore|gitattributes|editorconfig|npmrc|nvmrc)$/.test(ext)) return 'cfg'
      if (/^(md|mdx|txt|rst)$/.test(ext)) return 'doc'
      if (/^(png|jpg|jpeg|gif|webp|svg|ico|avif|bmp)$/.test(ext)) return 'img'
      if (/^(sh|bash|zsh|fish|ps1)$/.test(ext)) return 'shell'
      if (/^(html|htm|css|scss|less)$/.test(ext)) return 'web'
      if (/^(sql|graphql|gql|proto)$/.test(ext)) return 'data'
      return 'gen'
    }

    function fileTagOf (name) {
      const ext = extensionOf(name)
      if (FILE_TAGS[ext]) return FILE_TAGS[ext]
      return ext === '' ? '·' : ext.slice(0, 3).toUpperCase()
    }

    function fileBadge (name) {
      return h('span', { className: 'dpr-fbadge ' + fileClassOf(name) }, fileTagOf(name))
    }

    function pageIcon (size) {
      return svg({ size }, [
        h('path', { key: 'p', d: 'M4.2 1.8h4.6L12 4.9v9.3a.9.9 0 0 1-.9.9H4.2a.9.9 0 0 1-.9-.9V2.7a.9.9 0 0 1 .9-.9Z' }),
        h('path', { key: 'q', d: 'M8.7 2v3h3' }),
      ])
    }
    function imageIcon (size) {
      return svg({ size }, [
        h('rect', { key: 'r', x: 2, y: 3, width: 12, height: 10, rx: 1.5 }),
        h('circle', { key: 'c', cx: 6, cy: 6.6, r: 1.1 }),
        h('path', { key: 'p', d: 'M3 11.6l3.2-3 2.4 2.2 2-1.8 2.4 2.4' }),
      ])
    }
    function playIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M5.2 3.4l7.2 4.6-7.2 4.6V3.4Z' })])
    }
    function stopIcon (size) {
      return svg({ size }, [h('rect', { key: 'r', x: 4.2, y: 4.2, width: 7.6, height: 7.6, rx: 1.4 })])
    }
    function externalIcon (size) {
      return svg({ size }, [
        h('path', { key: 'p', d: 'M6.6 3H3.5a1 1 0 0 0-1 1v8.1a1 1 0 0 0 1 1h8.1a1 1 0 0 0 1-1V9.2' }),
        h('path', { key: 'q', d: 'M9.7 2.6h3.7v3.7M13.1 2.9L7.6 8.4' }),
      ])
    }
    function copyIcon (size) {
      return svg({ size }, [
        h('rect', { key: 'r', x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.4 }),
        h('path', { key: 'p', d: 'M10.5 5.3V3.6a1 1 0 0 0-1-1H3.6a1 1 0 0 0-1 1v5.9a1 1 0 0 0 1 1h1.7' }),
      ])
    }
    function searchIcon (size) {
      return svg({ size }, [
        h('circle', { key: 'c', cx: 7.1, cy: 7.1, r: 3.9 }),
        h('path', { key: 'p', d: 'M10.1 10.1l3.1 3.1' }),
      ])
    }
    function upIcon (size) {
      return svg({ size }, [h('path', { key: 'p', d: 'M8 12.4V3.9M4.5 7.3L8 3.7l3.5 3.6' })])
    }

    function copyText (value) {
      try {
        if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          return navigator.clipboard.writeText(String(value)).then(function () { return true }, function () { return false })
        }
      } catch { /* clipboard is optional */ }
      return Promise.resolve(false)
    }

    function fullTime (ms) {
      if (!ms) return ''
      try { return new Date(Number(ms)).toLocaleString() } catch { return '' }
    }

    /** Breadcrumbs from the workspace root down to one remote path. */
    function remoteCrumbs (root, path, username) {
      const value = trimSlash(path || '/')
      const base = trimSlash(root || '/')
      const user = String(username || '')
      const atHome = base === '/root' || (user !== '' && (base === '/home/' + user || base === '/Users/' + user))
      const crumbs = []
      if (base !== '/' && (value === base || value.startsWith(base + '/'))) {
        crumbs.push({ name: atHome ? '~' : baseName(base), path: base, root: true, home: atHome })
        let current = base
        for (const segment of (value === base ? [] : value.slice(base.length + 1).split('/'))) {
          if (segment === '') continue
          current = current + '/' + segment
          crumbs.push({ name: segment, path: current })
        }
        return crumbs
      }
      crumbs.push({ name: '/', path: '/' })
      let current = ''
      for (const segment of value.split('/')) {
        if (segment === '') continue
        current = current + '/' + segment
        crumbs.push({ name: segment, path: current })
      }
      return crumbs
    }

    /** The saved machine a mirror belongs to (hostId first, then host:port). */
    function hostForMirror (mirror, hosts) {
      if (!mirror) return null
      const list = hosts || []
      if (mirror.hostId) {
        const byId = list.find(function (host) { return host.id === mirror.hostId })
        if (byId) return byId
      }
      const byExact = list.find(function (host) {
        return host.host === mirror.host && Number(host.port || 22) === Number(mirror.port || 22)
      })
      if (byExact) return byExact
      return list.find(function (host) { return host.host === mirror.host }) || null
    }

    /** The current Session's cwd, as a plain value (stable across renders). */
    function useSessionCwd (props) {
      return typeof props.useSessions === 'function'
        ? props.useSessions(function (snapshot) {
          return props.sessionId && snapshot && snapshot.byId ? (snapshot.byId[props.sessionId] || {}).cwd : undefined
        })
        : undefined
    }

    function SkeletonRows (props) {
      const rows = []
      for (let index = 0; index < (props.count || 6); index++) {
        rows.push(h('div', {
          key: index,
          className: 'dpr-skelline',
          style: { width: (46 + (index * 13) % 42) + '%', margin: '9px 10px' },
        }))
      }
      return h('div', null, rows)
    }

    // Monokai colours for the remote code preview. The file browser is a
    // read-only surface, so a fixed editor theme is intentional (and readable
    // on both the light and dark app chrome).
    const MONOKAI_KEYWORDS = new Set([
      'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
      'def', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
      'finally', 'fn', 'for', 'from', 'func', 'function', 'go', 'if', 'impl', 'import',
      'in', 'interface', 'let', 'loop', 'match', 'mod', 'mut', 'new', 'nil', 'null',
      'package', 'pub', 'raise', 'require', 'return', 'self', 'static', 'struct', 'switch', 'this', 'module', 'replace', 'exclude', 'retract',
      'throw', 'trait', 'true', 'try', 'type', 'typeof', 'use', 'var', 'while', 'with',
      'yield', 'None', 'True', 'False',
    ])
    const CODE_TOKEN = /(\/\/[^\n]*|\/\*.*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([A-Za-z_$][\w$]*)|([=+\-*/%<>!&|^~?:]+)/g

    function tokenizeCodeLine (line) {
      const text = String(line)
      if (/^\s*#/.test(text)) return [{ text, kind: 'com' }]
      const out = []
      let last = 0
      CODE_TOKEN.lastIndex = 0
      let match = CODE_TOKEN.exec(text)
      while (match !== null) {
        if (match.index > last) out.push({ text: text.slice(last, match.index) })
        let kind = ''
        if (match[1] !== undefined) kind = 'com'
        else if (match[2] !== undefined) kind = 'str'
        else if (match[3] !== undefined) kind = 'num'
        else if (match[4] !== undefined) {
          const word = match[4]
          const before = match.index > 0 ? text.charAt(match.index - 1) : ''
          const after = text.slice(match.index + word.length)
          // A module path segment such as `poller-go` or `go-redis` is not the
          // `go` keyword; only colour keywords in code position.
          const inPath = /[\/.-]/.test(before) && word === word.toLowerCase()
          if (MONOKAI_KEYWORDS.has(word) && !inPath) kind = 'kw'
          else if (/^\s*\(/.test(after)) kind = 'fn'
          else if (/^[A-Z]/.test(word)) kind = 'type'
        } else if (match[5] !== undefined) kind = 'op'
        out.push({ text: match[0], kind })
        last = match.index + match[0].length
        match = CODE_TOKEN.exec(text)
      }
      if (last < text.length) out.push({ text: text.slice(last) })
      return out.length === 0 ? [{ text: ' ', kind: '' }] : out
    }

    /**
     * Make a conversation view use the full height its owner gives it. DSH's
     * view wrapper has no height of its own, so a flex view otherwise stops at
     * its intrinsic size and leaves a large empty band below.
     */
    function useFillViewHeight (ref) {
      React.useEffect(function () {
        const element = ref.current
        if (!element) return undefined
        const area = element.closest('[class*="viewArea"]')
        if (!area) return undefined
        const sync = function () {
          const height = area.clientHeight
          if (height > 0) element.style.height = height + 'px'
        }
        sync()
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null
        if (observer) observer.observe(area)
        window.addEventListener('resize', sync)
        return function () {
          if (observer) observer.disconnect()
          window.removeEventListener('resize', sync)
          element.style.height = ''
        }
      }, [])
    }

    /**
     * A small VS Code-shaped editor: a transparent textarea drives selection and
     * input, while a syntax-highlighted pre and a line-number gutter render
     * behind it. This keeps native undo, IME, selection and scrolling while
     * giving text files the same Monokai colours as the read-only preview.
     */
    function CodeEditor (props) {
      const value = String(props.value === undefined || props.value === null ? '' : props.value)
      const lines = value.split('\n')
      const inputRef = React.useRef(null)
      const preRef = React.useRef(null)
      const gutterRef = React.useRef(null)
      const [composing, setComposing] = React.useState(false)
      const syncScroll = function () {
        const input = inputRef.current
        if (!input) return
        if (preRef.current) {
          preRef.current.scrollTop = input.scrollTop
          preRef.current.scrollLeft = input.scrollLeft
        }
        if (gutterRef.current) gutterRef.current.scrollTop = input.scrollTop
      }
      React.useLayoutEffect(syncScroll, [value])
      const onKeyDown = function (event) {
        if ((event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === 's') {
          event.preventDefault()
          props.onSave()
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          const input = event.currentTarget
          const start = input.selectionStart
          const end = input.selectionEnd
          const next = value.slice(0, start) + '  ' + value.slice(end)
          props.onChange(next)
          requestAnimationFrame(function () {
            if (!inputRef.current) return
            inputRef.current.selectionStart = inputRef.current.selectionEnd = start + 2
            syncScroll()
          })
        }
      }
      const base = {
        fontFamily: T.mono,
        fontSize: '11.5px',
        lineHeight: '18px',
        tabSize: 2,
        boxSizing: 'border-box',
      }
      return h('div', {
        className: 'dpr-editor',
        style: { position: 'absolute', inset: 0, display: 'flex', minWidth: 0, minHeight: 0, background: '#272822', borderRadius: 8, overflow: 'hidden' },
      },
      h('div', {
        ref: gutterRef,
        className: 'dpr-editor-gutter',
        'aria-hidden': 'true',
        style: { ...base, flex: '0 0 46px', overflow: 'hidden', padding: '10px 8px 0 0', textAlign: 'right', color: '#75715e', userSelect: 'none' },
      }, lines.map(function (_, index) {
        return h('div', { key: index, className: 'dpr-editor-ln' }, String(index + 1))
      })),
      h('div', {
        className: 'dpr-editor-code',
        style: { position: 'relative', flex: '1 1 auto', minWidth: 0, height: '100%' },
      },
      h('pre', {
        ref: preRef,
        className: 'dpr-editor-highlight',
        'aria-hidden': 'true',
        style: { ...base, position: 'absolute', inset: 0, margin: 0, padding: '10px 12px', overflow: 'hidden', whiteSpace: 'pre', pointerEvents: 'none', color: '#f8f8f2', opacity: composing ? 0 : 1 },
      }, lines.map(function (line, index) {
        const tokens = tokenizeCodeLine(line)
        return h('div', { key: index, className: 'dpr-editor-line' }, tokens.map(function (token, position) {
          return h('span', {
            key: position,
            className: token.kind === '' ? undefined : 'dpr-tok-' + token.kind,
          }, token.text)
        }))
      })),
      h('textarea', {
        ref: inputRef,
        className: 'dpr-editor-input',
        value,
        'aria-label': tr('编辑文件内容', 'Edit file contents'),
        spellCheck: false,
        wrap: 'off',
        autoFocus: true,
        onScroll: syncScroll,
        onKeyDown,
        onCompositionStart: function () { setComposing(true) },
        onCompositionEnd: function () { setComposing(false) },
        onChange: function (event) { props.onChange(event.target.value) },
        style: { ...base, position: 'absolute', inset: 0, width: '100%', height: '100%', margin: 0, padding: '10px 12px', border: 0, outline: 'none', resize: 'none', background: 'transparent', color: composing ? '#f8f8f2' : 'transparent', caretColor: '#f8f8f2', whiteSpace: 'pre', overflow: 'auto', zIndex: 2 },
      })))
    }

    // ── 文件：remote file browser ──────────────────────────────────────────
    function RemoteFilesView (props) {
      const store = useRemoteStore()
      const cwd = useSessionCwd(props)
      const mirror = mirrorForCwd(cwd, store.mirrors)
      const mirrorKey = mirror ? mirror.dir : ''
      const rootPath = mirror ? trimSlash(mirror.remotePath) : ''

      /** Where to open: the workspace root, or the folder the Session works in. */
      const startPath = React.useMemo(function () {
        if (!mirror) return ''
        const base = trimSlash(mirrorBase(mirror))
        const value = trimSlash(cwd || '')
        if (value && value !== base && value.indexOf(base + '/') === 0) return rootPath + value.slice(base.length)
        return rootPath
      }, [mirrorKey, cwd, rootPath])

      const [path, setPath] = React.useState('')
      const [tick, setTick] = React.useState(0)
      const [listing, setListing] = React.useState({ loading: false, error: '', data: null })
      const [selected, setSelected] = React.useState('')
      const [preview, setPreview] = React.useState({ loading: false, error: '', file: null })
      const [pickerOpen, setPickerOpen] = React.useState(false)
      const [copied, setCopied] = React.useState(false)
      const [editor, setEditor] = React.useState(null)
      const [saveFlash, setSaveFlash] = React.useState(false)
      const seqRef = React.useRef(0)
      const previewSeq = React.useRef(0)
      const copyTimer = React.useRef(0)
      const saveTimer = React.useRef(0)
      const rootRef = React.useRef(null)
      useFillViewHeight(rootRef)

      React.useEffect(function () {
        return function () {
          if (copyTimer.current) clearTimeout(copyTimer.current)
          if (saveTimer.current) clearTimeout(saveTimer.current)
        }
      }, [])

      const copyPath = function (value) {
        void copyText(value).then(function (ok) {
          if (!ok) return
          setCopied(true)
          if (copyTimer.current) clearTimeout(copyTimer.current)
          copyTimer.current = setTimeout(function () { setCopied(false) }, 1400)
        })
      }

      // A different workspace (or a session switch) resets navigation.
      React.useEffect(function () {
        seqRef.current += 1
        previewSeq.current += 1
        setPath('')
        setSelected('')
        setPreview({ loading: false, error: '', file: null })
        setListing({ loading: false, error: '', data: null })
        setEditor(null)
      }, [mirrorKey])

      React.useEffect(function () {
        if (startPath !== '' && path === '') setPath(startPath)
      }, [startPath, path])

      React.useEffect(function () {
        if (!mirror || path === '') return undefined
        const seq = ++seqRef.current
        let alive = true
        setListing(function (previous) { return { loading: true, error: '', data: previous.data } })
        api('GET', PREFIX + '/fs/list?dir=' + q(mirror.dir) + '&path=' + q(path))
          .then(function (data) {
            if (!alive || seq !== seqRef.current) return
            setListing({ loading: false, error: '', data: data })
          })
          .catch(function (failure) {
            if (!alive || seq !== seqRef.current) return
            setListing({ loading: false, error: browseMessage(failure), data: null })
          })
        return function () { alive = false }
      }, [mirrorKey, path, tick])

      /** Ask before throwing away unsaved text; returns true when it is safe to continue. */
      const leaveEditor = function () {
        if (!editor) return true
        if (editor.content !== editor.base && typeof window !== 'undefined' && typeof window.confirm === 'function') {
          const ok = window.confirm(tr('有未保存的修改，确定放弃？', 'Discard unsaved changes?'))
          if (!ok) return false
        }
        setEditor(null)
        return true
      }

      const canEditFile = function (file) {
        return !!(file && file.kind === 'text' && !file.truncated && String(file.content || '').split('\n').length <= 2000)
      }

      const revertEdit = function () {
        if (!editor || editor.saving || editor.content === editor.base) return
        setEditor({ ...editor, content: editor.base, error: '' })
      }

      const saveEdit = function () {
        if (!editor || !mirror || editor.saving) return
        const draft = editor
        setSaveFlash(false)
        setEditor({ ...draft, saving: true, error: '' })
        api('POST', PREFIX + '/fs/write', { dir: mirror.dir, path: draft.path, content: draft.content })
          .then(function (saved) {
            setPreview(function (previous) {
              if (!previous.file || previous.file.path !== draft.path) return previous
              return {
                loading: false,
                error: '',
                file: {
                  ...previous.file,
                  content: draft.content,
                  size: saved && typeof saved.size === 'number' ? saved.size : utf8Length(draft.content),
                  mtime: saved && saved.mtime ? saved.mtime : previous.file.mtime,
                  truncated: false,
                },
              }
            })
            setEditor(function (previous) {
              return previous && previous.path === draft.path
                ? { ...previous, base: draft.content, saving: false, error: '' }
                : previous
            })
            setSaveFlash(true)
            if (saveTimer.current) clearTimeout(saveTimer.current)
            saveTimer.current = setTimeout(function () { setSaveFlash(false) }, 1600)
            setTick(function (n) { return n + 1 })
          })
          .catch(function (failure) {
            setEditor(function (previous) {
              return previous && previous.path === draft.path
                ? { ...previous, saving: false, error: messageOf(failure) }
                : previous
            })
          })
      }

      const enterPath = function (target) {
        if (!target || target === path) return
        if (!leaveEditor()) return
        setPath(target)
        setSelected('')
        setPreview({ loading: false, error: '', file: null })
      }

      const openPreview = function (entry) {
        if (!mirror) return
        if (editor && editor.path === entry.path) return
        if (!leaveEditor()) return
        setSelected(entry.path)
        const seq = ++previewSeq.current
        setPreview({
          loading: true,
          error: '',
          file: { name: entry.name, path: entry.path, size: entry.size, mtime: entry.mtime, ext: entry.ext, kind: '' },
        })
        api('GET', PREFIX + '/fs/read?dir=' + q(mirror.dir) + '&path=' + q(entry.path))
          .then(function (file) {
            if (seq !== previewSeq.current) return
            setPreview({ loading: false, error: '', file: file })
            if (canEditFile(file)) {
              setSaveFlash(false)
              setEditor({ path: file.path, content: String(file.content || ''), base: String(file.content || ''), saving: false, error: '' })
            } else {
              setEditor(null)
            }
          })
          .catch(function (failure) {
            if (seq !== previewSeq.current) return
            setPreview({ loading: false, error: browseMessage(failure), file: null })
            setEditor(null)
          })
      }

      const openPickedWorkspace = async function (dir) {
        setPickerOpen(false)
        await store.load(true)
        try {
          if (services.workspaces && typeof services.workspaces.create === 'function') {
            const view = await services.workspaces.create({ path: dir })
            if (services.uiWorkspace && typeof services.uiWorkspace.openWorkspace === 'function' && view && view.workspaceId) {
              await services.uiWorkspace.openWorkspace(view.workspaceId)
            }
          }
        } catch { /* the mapping exists; the settings page can open it later */ }
      }

      if (!store.loaded) {
        return h('div', { ref: rootRef, className: 'dpr-fv' },
          h('div', { className: 'dpr-nomirror' },
            h('span', { className: 'dpr-spin' }),
            h('p', null, tr('正在读取远程工作区…', 'Loading remote workspaces…'))))
      }

      if (!mirror) {
        return h('div', { ref: rootRef, className: 'dpr-fv' },
          h('div', { className: 'dpr-nomirror' },
            monitorIcon(30),
            h('strong', null, tr('这个会话不在远程工作区里', 'This session is not a remote workspace')),
            h('p', null, tr('文件浏览直接通过 SFTP 读远端主机。把一台机器上的目录添加为远程工作区后，这个标签页会列出它的文件，并支持文本与图片预览。', 'The browser reads the host over SFTP. Add a directory on a machine as a remote workspace and this tab lists its files, with text and image previews.')),
            h('div', { className: 'dpr-nm-actions' },
              h('button', { type: 'button', className: 'dpr-btn primary', onClick: function () { setPickerOpen(true) } }, plusIcon(13), tr('添加远程目录', 'Add remote directory')),
              h('button', { type: 'button', className: 'dpr-btn', onClick: function () { void store.load(true) } }, refreshIcon(12), tr('刷新', 'Refresh')))),
          pickerOpen
            ? h(DirectoryPicker, {
              open: true,
              mode: 'standalone',
              initialHostId: store.hosts.length === 1 ? store.hosts[0].id : '',
              onClose: function () { setPickerOpen(false) },
              onPicked: openPickedWorkspace,
            })
            : null)
      }

      const entries = listing.data && Array.isArray(listing.data.entries) ? listing.data.entries : []
      const shown = entries
      const currentPath = listing.data && listing.data.path ? listing.data.path : path
      const parentPath = currentPath === '/' ? '' : currentPath.slice(0, Math.max(1, currentPath.lastIndexOf('/')))
      const crumbs = remoteCrumbs(rootPath, currentPath, mirror.username)
      const file = preview.file
      const atRoot = currentPath === rootPath
      const editing = !!(editor && file && editor.path === file.path)
      const dirty = !!(editing && editor.content !== editor.base)
      const textLineCount = file ? String(file.content || '').split('\n').length : 0
      const metaParts = editing
        ? [formatBytes(utf8Length(editor.content)), dirty ? tr('未保存', 'Unsaved') : tr('未修改', 'No changes')]
        : file
          ? [formatBytes(file.size), fullTime(file.mtime)].filter(Boolean)
          : [tr('尚未选择文件', 'No file selected')]
      if (saveFlash) metaParts.push(tr('已保存', 'Saved'))

      let listBody = null
      if (listing.error !== '') {
        listBody = h('div', { className: 'dpr-fp-notice' }, alertIcon(13),
          h('span', { style: { flex: '1 1 auto', minWidth: 0 } }, listing.error),
          h('button', { type: 'button', className: 'dpr-btn sm', onClick: function () { setTick(function (n) { return n + 1 }) } }, tr('重试', 'Retry')))
      } else if (listing.loading && !listing.data) {
        listBody = h(SkeletonRows, { count: 7 })
      } else if (shown.length === 0) {
        listBody = h('div', { style: { padding: '22px 10px', textAlign: 'center', color: T.muted, fontSize: 12 } },
          tr('（空目录）', '(empty directory)'))
      } else {
        listBody = shown.map(function (entry) {
          const isDir = entry.type === 'dir'
          return h('button', {
            key: entry.path,
            type: 'button',
            className: 'dpr-frow' + (entry.name.charAt(0) === '.' ? ' quiet' : ''),
            'aria-selected': isDir ? undefined : selected === entry.path,
            title: entry.path,
            onClick: isDir
              ? function () { enterPath(entry.path) }
              : function () { openPreview(entry) },
          },
          isDir ? h('span', { className: 'dpr-fdir' }, folderIcon(14)) : fileBadge(entry.name),
          h('span', { className: 'dpr-fname' }, entry.name),
          isDir
            ? h('span', { className: 'dpr-fmeta' }, entry.link ? tr('链接', 'link') : '')
            : h('span', { className: 'dpr-fmeta' }, formatBytes(entry.size)))
        })
      }

      let previewBody = null
      if (preview.loading) {
        previewBody = h(SkeletonRows, { count: 9 })
      } else if (preview.error !== '') {
        previewBody = h('div', { className: 'dpr-fp-notice' }, alertIcon(13), h('span', null, preview.error))
      } else if (!file) {
        previewBody = h('div', { className: 'dpr-fp-empty' },
          pageIcon(26),
          h('strong', null, tr('选择左边的文件', 'Select a file')),
          h('div', null, tr('文本会带行号显示，图片直接预览；二进制文件只显示大小。', 'Text opens with line numbers, images preview inline, binary files report their size.')))
      } else if (editing) {
        previewBody = h(CodeEditor, {
          key: editor.path,
          value: editor.content,
          onChange: function (value) {
            setEditor(function (previous) { return previous ? { ...previous, content: value, error: '' } : previous })
          },
          onSave: saveEdit,
        })
      } else if (file.kind === 'image') {
        previewBody = h('div', { className: 'dpr-fp-img' },
          h('img', {
            src: apiPath(PREFIX + '/fs/raw?dir=' + q(mirror.dir) + '&path=' + q(file.path)),
            alt: file.name,
            loading: 'lazy',
          }))
      } else if (file.kind === 'binary') {
        previewBody = h('div', { className: 'dpr-fp-empty' },
          imageIcon(24),
          h('strong', null, tr('无法预览二进制文件', 'Binary file')),
          h('div', null, formatBytes(file.size) + ' · ' + (file.reason === 'too-large' ? tr('文件过大', 'too large to preview') : tr('不是文本内容', 'not text'))))
      } else if (file.kind === 'text') {
        const lines = String(file.content || '').split('\n')
        const clipped = textLineCount > 2000
        const visible = clipped ? lines.slice(0, 2000) : lines
        previewBody = h('div', null,
          h('pre', { className: 'dpr-code' }, visible.map(function (line, index) {
            const tokens = tokenizeCodeLine(line)
            return h('div', { key: index, className: 'dpr-code-line' },
              h('span', { className: 'dpr-ln' }, String(index + 1)),
              h('span', { className: 'dpr-src' }, tokens.map(function (token, position) {
                return h('span', {
                  key: position,
                  className: token.kind === '' ? undefined : 'dpr-tok-' + token.kind,
                }, token.text)
              })))
          })),
          (file.truncated || clipped)
            ? h('div', { className: 'dpr-fp-notice' }, alertIcon(12), h('span', null, tr('已截断显示：远端文件较大。', 'Truncated: the remote file is large.')))
            : null)
      } else {
        previewBody = h(SkeletonRows, { count: 4 })
      }

      return h('div', { ref: rootRef, className: 'dpr-fv' },
        h('div', { className: 'dpr-fv-head' },
          h('span', { className: 'dpr-fv-host', title: (mirror.username ? mirror.username + '@' : '') + mirror.host + ':' + mirror.port },
            h('span', { style: { display: 'inline-flex', color: T.ok } }, monitorIcon(11)),
            h('span', null, mirror.hostName || mirror.host)),
          h('button', {
            type: 'button',
            className: 'dpr-icon-btn',
            title: tr('上一级', 'Up one level'),
            disabled: currentPath === '/' || listing.loading,
            onClick: function () { enterPath(parentPath) },
          }, upIcon(13)),
          h('div', { className: 'dpr-crumbs', title: currentPath }, crumbs.map(function (crumb, index) {
            return h('button', {
              key: crumb.path + index,
              type: 'button',
              className: 'dpr-crumb' + (index === crumbs.length - 1 ? ' last' : ''),
              title: crumb.path,
              onClick: function () { enterPath(crumb.path) },
            }, crumb.home ? homeIcon(11) : (crumb.root ? folderIcon(11) : null), crumb.name, index === crumbs.length - 1 ? null : '›')
          })),
          file
            ? h('div', { className: 'dpr-fv-file' },
              h('span', { className: 'dpr-fdir', style: { color: T.secondary } }, fileBadge(file.name)),
              h('span', { className: 'dpr-fv-name', title: file.path }, file.name),
              h('span', {
                className: 'dpr-fv-meta' + (editing && editor.error ? ' warn' : ''),
                title: editing && editor.error ? editor.error : (metaParts.join(' · ') || ''),
              }, editing && editor.error
                ? tr('保存失败：', 'Save failed: ') + editor.error
                : metaParts.join(' · ')))
            : null,
          h('div', { className: 'dpr-fv-actions' },
            editing
              ? h('button', {
                type: 'button',
                className: 'dpr-btn sm ghost dpr-save',
                disabled: editor.saving || !dirty,
                title: tr('保存 (⌘S / Ctrl+S)', 'Save (⌘S / Ctrl+S)'),
                onClick: saveEdit,
              }, checkIcon(12), editor.saving ? tr('保存中…', 'Saving…') : tr('保存', 'Save'))
              : null,
            editing
              ? h('button', {
                type: 'button',
                className: 'dpr-btn sm ghost',
                disabled: editor.saving || !dirty,
                title: tr('还原为磁盘上的内容', 'Revert to the saved file'),
                onClick: revertEdit,
              }, tr('还原', 'Revert'))
              : null,
            file
              ? h('button', {
                type: 'button',
                className: 'dpr-icon-btn',
                title: copied ? tr('已复制', 'Copied') : tr('复制远端路径', 'Copy remote path'),
                style: copied ? { color: T.ok } : undefined,
                onClick: function () { copyPath(file.path) },
              }, copied ? checkIcon(13) : copyIcon(13))
              : null),
          h('button', {
            type: 'button',
            className: 'dpr-btn sm ghost',
            disabled: atRoot,
            title: tr('回到工作区根目录', 'Back to the workspace root'),
            onClick: function () { enterPath(rootPath) },
          }, folderIcon(12), tr('工作区', 'Workspace')),
          h('button', {
            type: 'button',
            className: 'dpr-btn sm ghost',
            disabled: listing.loading,
            onClick: function () { setTick(function (n) { return n + 1 }) },
          }, refreshIcon(12), tr('刷新', 'Refresh'))),
        h('div', { className: 'dpr-fv-body' },
          h('div', { className: 'dpr-fcol tall' },
            h('div', { className: 'dpr-flist' }, listBody),
            h('div', { className: 'dpr-ffoot' },
              h('span', null, entries.length + tr(' 项', ' items')),
              listing.data && listing.data.truncated ? h('span', { style: { color: T.warn } }, tr('已截断', 'truncated')) : null,
              h('span', { style: { flex: '1 1 auto' } }),
              listing.data && listing.data.outsideRoot ? h('span', { style: { color: T.warn } }, tr('工作区之外', 'outside workspace')) : null)),
          h('div', { className: 'dpr-fp tall' },
            h('div', { key: file ? file.path : 'empty', className: 'dpr-fp-body' }, previewBody))))
    }

    // ── 端口：SSH local port forwarding ────────────────────────────────────
    function RemotePortsView (props) {
      const store = useRemoteStore()
      const cwd = useSessionCwd(props)
      const mirror = mirrorForCwd(cwd, store.mirrors)
      const preferredHost = hostForMirror(mirror, store.hosts)

      const [hostId, setHostId] = React.useState('')
      const [rows, setRows] = React.useState([])
      const [loading, setLoading] = React.useState(true)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [detect, setDetect] = React.useState({ open: false, loading: false, ports: [], error: '' })
      const [editor, setEditor] = React.useState(null)

      React.useEffect(function () {
        void store.load(true)
      }, [])

      // Default to the Session's machine; keep a manual choice as long as it exists.
      React.useEffect(function () {
        if (store.hosts.length === 0) return
        const alive = store.hosts.some(function (host) { return host.id === hostId })
        if (alive) return
        setHostId(preferredHost ? preferredHost.id : store.hosts[0].id)
      }, [store.hosts, hostId, preferredHost])

      const load = React.useCallback(function (silent) {
        if (hostId === '') return Promise.resolve()
        if (silent !== true) setLoading(true)
        return api('GET', PREFIX + '/forwards?hostId=' + q(hostId))
          .then(function (data) {
            setRows(Array.isArray(data.rows) ? data.rows : [])
            setError('')
          })
          .catch(function (failure) { setError(messageOf(failure)) })
          .then(function () { setLoading(false) })
      }, [hostId])

      React.useEffect(function () { void load(false) }, [load])
      React.useEffect(function () {
        const timer = setInterval(function () { void load(true) }, 5000)
        return function () { clearInterval(timer) }
      }, [load])

      const call = async function (action, extra, key) {
        if (busy !== '') return null
        setBusy(key)
        setNotice(null)
        try {
          const data = await api('POST', PREFIX + '/forwards', Object.assign({ action: action, hostId: hostId }, extra || {}))
          if (Array.isArray(data.rows)) setRows(data.rows)
          if (data.row && data.row.error) setNotice({ tone: 'error', text: data.row.error })
          return data
        } catch (failure) {
          setNotice({ tone: 'error', text: messageOf(failure) })
          return null
        } finally {
          setBusy('')
        }
      }

      const forwardPort = async function (port, key) {
        const data = await call('add', { remotePort: Number(port) }, key)
        if (data) {
          setDetect(function (previous) {
            return { open: previous.open, loading: false, error: previous.error, ports: previous.ports.filter(function (row) { return row.port !== Number(port) }) }
          })
        }
      }

      const scanPorts = async function () {
        setDetect({ open: true, loading: true, ports: [], error: '' })
        try {
          const data = await api('GET', PREFIX + '/forwards/detect?hostId=' + q(hostId))
          setDetect({
            open: true,
            loading: false,
            ports: Array.isArray(data.ports) ? data.ports : [],
            error: data.unsupported ? tr('远端没有 ss / netstat / lsof，无法自动检测端口。', 'The host has no ss / netstat / lsof, so ports cannot be detected.') : '',
          })
        } catch (failure) {
          setDetect({ open: true, loading: false, ports: [], error: messageOf(failure) })
        }
      }

      const host = store.hosts.find(function (item) { return item.id === hostId }) || null

      if (!store.loaded) {
        return h('div', { className: 'dpr-pv' },
          h('div', { className: 'dpr-empty', style: { marginTop: 8 } },
            h('span', { className: 'dpr-spin' }),
            h('p', null, tr('正在读取机器列表…', 'Loading machines…'))))
      }

      if (store.hosts.length === 0) {
        return h('div', { className: 'dpr-pv' },
          h('div', { className: 'dpr-empty', style: { marginTop: 8 } },
            monitorIcon(26),
            h('strong', null, tr('还没有机器', 'No machines yet')),
            h('p', null, tr('端口转发需要一台 SSH 主机。添加机器后，可以把远端服务映射到本机 localhost。', 'Port forwarding needs an SSH host. Once one is added, services on it can be mapped to localhost here.')),
            h('div', { style: { display: 'flex', gap: 8 } },
              h('button', { type: 'button', className: 'dpr-btn primary sm', onClick: function () { setEditor(EMPTY_HOST) } }, plusIcon(12), tr('添加机器', 'Add machine')),
              h('button', { type: 'button', className: 'dpr-btn sm', onClick: function () { void store.load(true) } }, refreshIcon(12), tr('刷新', 'Refresh')))),
          editor
            ? h(HostEditor, {
              open: true,
              value: editor,
              onClose: function () { setEditor(null) },
              onSaved: function () { setNotice({ tone: 'ok', text: tr('机器已保存。', 'Machine saved.') }) },
            })
            : null)
      }

      const headBar = h('div', { className: 'dpr-pv-head' },
        h('div', { className: 'dpr-pv-host' },
          h('select', {
            className: 'dpr-select',
            value: hostId,
            onChange: function (event) { setHostId(event.target.value) },
          }, store.hosts.map(function (item) {
            return h('option', { key: item.id, value: item.id }, item.name || item.host)
          })),
          host
            ? h('span', { className: 'dpr-note' }, (host.username ? host.username + '@' : '') + host.host + ':' + (host.port || 22))
            : null),
        h('span', { className: 'dpr-spacer' }),
        h('button', {
          type: 'button',
          className: 'dpr-btn sm',
          disabled: hostId === '' || detect.loading,
          onClick: scanPorts,
        }, searchIcon(12), detect.loading ? tr('检测中…', 'Scanning…') : tr('检测端口', 'Detect ports')),
        h('button', {
          type: 'button',
          className: 'dpr-icon-btn',
          title: tr('刷新', 'Refresh'),
          disabled: loading,
          onClick: function () { void load(false) },
        }, refreshIcon(12)))

      const noticeBar = notice
        ? h('div', { className: 'dpr-notice ' + (notice.tone === 'error' ? 'error' : 'ok') },
          notice.tone === 'error' ? alertIcon(13) : checkIcon(13),
          h('span', { style: { flex: '1 1 auto', minWidth: 0 } }, notice.text),
          h('button', { type: 'button', className: 'dpr-icon-btn', title: tr('关闭', 'Dismiss'), onClick: function () { setNotice(null) } }, closeIcon(11)))
        : null

      const errorBar = error === ''
        ? null
        : h('div', { className: 'dpr-alert' }, alertIcon(13), h('span', { style: { flex: '1 1 auto' } }, error))

      const detectRows = detect.ports.map(function (row) {
        return h('div', { key: row.port, className: 'dpr-pdetect-row' },
          h('span', { className: 'dpr-dport' }, String(row.port)),
          h('span', { className: 'dpr-dproc', title: (row.address || '') + ':' + row.port },
            row.process || (row.address ? row.address : '—')),
          h('button', {
            type: 'button',
            className: 'dpr-btn sm',
            disabled: busy !== '',
            onClick: function () { void forwardPort(row.port, 'add:' + row.port) },
          }, tr('转发', 'Forward')))
      })

      const detectPanel = detect.open
        ? h('div', { className: 'dpr-pdetect' },
          h('div', { className: 'dpr-pdetect-head' },
            searchIcon(12),
            h('span', null, tr('远端正在监听', 'Listening on the host')),
            h('span', { className: 'dpr-spacer' }),
            detect.loading ? h('span', { className: 'dpr-spin' }) : null,
            h('button', {
              type: 'button',
              className: 'dpr-icon-btn',
              title: tr('关闭', 'Close'),
              onClick: function () { setDetect({ open: false, loading: false, ports: [], error: '' }) },
            }, closeIcon(11))),
          detect.error !== ''
            ? h('div', { className: 'dpr-note', style: { padding: '2px 4px 4px' } }, detect.error)
            : null,
          !detect.loading && detect.error === '' && detect.ports.length === 0
            ? h('div', { className: 'dpr-note', style: { padding: '2px 4px 4px' } }, tr('没有可转发的新端口。', 'No new listening port to forward.'))
            : detectRows)
        : null

      const tableRows = rows.map(function (row) {
        const running = row.status === 'running'
        const starting = row.status === 'starting'
        const localPort = Number(row.localPort) || 0
        const url = 'http://localhost:' + localPort
        const rowBusy = busy === 'start:' + row.id || busy === 'stop:' + row.id || busy === 'delete:' + row.id
        const portCell = h('span', { className: 'dpr-pport', 'data-live': running ? 'true' : 'false' },
          h('span', { className: 'dpr-pdot' }),
          String(row.remotePort))
        const addrCell = localPort > 0
          ? h('button', {
            type: 'button',
            className: 'dpr-paddr',
            title: url,
            onClick: function () {
              if (running) window.open(url, '_blank', 'noopener,noreferrer')
              else void copyText(url)
            },
          }, h('span', null, 'localhost:' + localPort), running ? externalIcon(11) : copyIcon(11))
          : h('span', { className: 'dpr-ptarget' }, tr('启动后分配', 'assigned on start'))
        const targetCell = h('span', { className: 'dpr-ptarget', title: row.remoteHost + ':' + row.remotePort },
          (row.label && row.label !== row.remoteHost + ':' + row.remotePort ? row.label + ' · ' : '') + row.remoteHost + ':' + row.remotePort)
        const statusCell = h('span', { style: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 } },
          h('span', { className: 'dpr-pill ' + row.status, title: row.error || '' },
            starting ? h('span', { className: 'dpr-spin', style: { width: 9, height: 9, borderWidth: 1.4 } }) : null,
            starting
              ? tr('启动中', 'starting')
              : running
                ? tr('运行中', 'running')
                : row.status === 'error'
                  ? tr('失败', 'failed')
                  : tr('已停止', 'stopped')),
          running && row.connections > 0
            ? h('span', { className: 'dpr-pconn', title: tr('活跃连接', 'Active connections') }, row.connections)
            : null)
        const actionsCell = h('span', { className: 'dpr-pact' },
          h('button', {
            type: 'button',
            className: 'dpr-icon-btn',
            title: running ? tr('停止转发', 'Stop forwarding') : tr('开始转发', 'Start forwarding'),
            disabled: rowBusy || starting,
            onClick: function () { void call(running ? 'stop' : 'start', { id: row.id }, (running ? 'stop:' : 'start:') + row.id) },
          }, running ? stopIcon(12) : playIcon(12)),
          h('button', {
            type: 'button',
            className: 'dpr-icon-btn',
            title: tr('复制地址', 'Copy address'),
            disabled: rowBusy || localPort === 0,
            onClick: function () {
              void copyText(url).then(function (ok) {
                if (ok) setNotice({ tone: 'ok', text: tr('已复制转发地址：', 'Address copied: ') + url })
              })
            },
          }, copyIcon(12)),
          h('button', {
            type: 'button',
            className: 'dpr-icon-btn',
            title: tr('删除转发', 'Remove forward'),
            disabled: rowBusy,
            onClick: function () { void call('delete', { id: row.id }, 'delete:' + row.id) },
          }, trashIcon(12)))
        return h('div', {
          key: row.id,
          className: 'dpr-prow',
          'data-busy': rowBusy ? 'true' : 'false',
        }, portCell, addrCell, targetCell, statusCell, actionsCell)
      })

      let tableBody = null
      if (loading && rows.length === 0) {
        tableBody = h(SkeletonRows, { count: 4 })
      } else if (rows.length === 0) {
        tableBody = h('div', { style: { padding: '26px 12px', textAlign: 'center', color: T.muted, fontSize: 12, lineHeight: 1.7 } },
          tr('还没有端口转发。', 'No port forwards yet.'),
          h('div', null, tr('点「检测端口」扫描远端服务，然后一键转发。', 'Use "Detect ports" to scan the host, then forward one with a click.')))
      } else {
        tableBody = tableRows
      }

      const table = h('div', { className: 'dpr-ptable' },
        h('div', { className: 'dpr-phead' },
          h('span', null, tr('端口', 'Port')),
          h('span', null, tr('转发地址', 'Forwarded address')),
          h('span', null, tr('远端目标', 'Remote target')),
          h('span', null, tr('状态', 'Status')),
          h('span', { style: { textAlign: 'right' } }, tr('操作', 'Actions'))),
        h('div', { className: 'dpr-pbody' }, tableBody))

      const foot = h('div', { className: 'dpr-pfoot' },
        h('span', null, tr('转发只监听 127.0.0.1，仅本机可访问；监听随插件进程存在，DSH 重启后需要重新启动。', 'Forwards bind 127.0.0.1 only and live inside the plugin process; restart DSH and start them again.')),
        h('span', { style: { flex: '1 1 auto' } }),
        h('span', null, rows.length + tr(' 条', ' forwards')))

      return h('div', { className: 'dpr-pv' }, headBar, noticeBar, errorBar, detectPanel, table, foot)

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
          ctx.inject(['webTerminals'], (inner) => {
            services.webTerminals = inner.get('webTerminals') || null
            inner.effect(() => () => { services.webTerminals = null }, 'dsh-plugin-remote.web-terminals')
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

      // The 文件/端口 tabs are for remote Sessions only. DSH's conversation.view
      // tabs are global, so register them while the active Session is bound to a
      // mirror and unregister them for local Sessions (a local project should
      // not grow two useless tabs).
      let viewSlotReady = false
      let viewDisposals = []
      const currentSessionId = () => {
        if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return ''
        const host = document.querySelector('[data-conversation-content]')
        return host && typeof host.getAttribute === 'function' ? host.getAttribute('data-conversation-session') : ''
      }
      // The terminal's remembered shell wins over the host default, so tell the
      // native terminal to prefer our "remote ssh" launcher for remote Sessions.
      const remoteShellTried = new Map()
      const preferRemoteShell = (sessionId) => {
        const terminals = services.webTerminals
        if (!sessionId || !terminals || typeof terminals.launchShells !== 'function' || typeof terminals.selectShell !== 'function') return
        const now = Date.now()
        if (now - (remoteShellTried.get(sessionId) || 0) < 15000) return
        remoteShellTried.set(sessionId, now)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15000)
        Promise.resolve(terminals.launchShells(sessionId, controller.signal)).then((choices) => {
          clearTimeout(timer)
          if (controller.signal.aborted) return
          const shells = (choices && choices.shells) || []
          const remote = shells.find((shell) => shell.name === 'remote ssh' || /(^|[\\/])remote ssh$/i.test(shell.path || ''))
          if (!remote || choices.selectedShell === remote.path) return
          terminals.selectShell(remote.path)
        }).catch(() => { clearTimeout(timer) })
      }
      const currentSessionRemote = () => {
        const sessionId = currentSessionId()
        if (!sessionId) return null
        const sessions = services.sessions
        const snapshot = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function'
          ? sessions.list.getSnapshot()
          : null
        const summary = snapshot && snapshot.byId ? snapshot.byId[sessionId] : null
        if (!summary || !summary.cwd) return null
        return mirrorForCwd(summary.cwd, remoteStore.mirrors) !== null
      }
      const disposeViewTabs = () => {
        for (const dispose of viewDisposals) {
          try { dispose() } catch { /* already disposed */ }
        }
        viewDisposals = []
      }
      const syncConversationViews = () => {
        if (!viewSlotReady) return
        const remote = currentSessionRemote()
        if (remote === null) return
        if (remote) preferRemoteShell(currentSessionId())
        if (remote && viewDisposals.length === 0) {
          try {
            viewDisposals = [
              slots.register({
                name: 'conversation.view',
                id: NAME + '-files',
                order: 50,
                label: () => tr('文件', 'Files'),
              }, RemoteFilesView),
              slots.register({
                name: 'conversation.view',
                id: NAME + '-ports',
                order: 51,
                label: () => tr('端口', 'Ports'),
              }, RemotePortsView),
            ]
          } catch (error) {
            viewDisposals = []
            try { console.warn('[dsh-plugin-remote] file/ports tabs unavailable:', error) } catch { /* no console */ }
          }
        } else if (!remote) {
          disposeViewTabs()
        }
      }
      const viewTimer = setInterval(syncConversationViews, 500)
      const stopViewStore = remoteStore.subscribe(syncConversationViews)
      window.addEventListener('focus', syncConversationViews)
      ctx.effect(() => () => {
        clearInterval(viewTimer)
        stopViewStore()
        window.removeEventListener('focus', syncConversationViews)
        disposeViewTabs()
      }, 'dsh-plugin-remote.conversation-views')
      slots.inject('conversation.view', () => {
        viewSlotReady = true
        syncConversationViews()
        return () => { viewSlotReady = false; disposeViewTabs() }
      })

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
