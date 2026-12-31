window.__ModuleLoader__.load({
  id: 'dsh-context-trim',
  factory(require) {
    let React = null;
    try {
      React = require('react');
    } catch {
      React = null;
    }
    const h = React !== null && typeof React.createElement === 'function' ? React.createElement : null;
    if (h === null) {
      return { inject: [], apply() {} };
    }
    const { useState, useEffect, useRef, useCallback } = React;
    const NS = 'dsh-context-trim';
    const HERO_SLOT = 'conversation.hero.options';
    const COMPOSER_SLOT = 'conversation.input.left';
    const HEADER_SLOT = 'conversation.session.header.actions';
    const STYLE_ID = 'dsh-context-trim-style';

    async function requestJson(path, init) {
      const headers = {};
      if (init && init.body !== undefined) headers['content-type'] = 'application/json';
      if (init && init.headers) Object.assign(headers, init.headers);
      const response = await fetch(path, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...init,
        headers,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) {
        throw new Error(payload?.error || ('HTTP ' + response.status));
      }
      return payload;
    }

    const zh = {
      toggleLabel: '上下文裁剪',
      enableLabel: '启用上下文裁剪',
      settings: '设置',
      settingsTitle: '上下文裁剪（无状态会话）',
      promptLabel: '会话提示词 SessionPrompt（每轮注入）',
      promptPlaceholder: '例如：每次回答结束后，把要点追加写入笔记（只追加，从不回读全文）。',
      keepLabel: '保留最近轮数',
      modeLabel: '更早轮次',
      modeIndex: '标题索引',
      modeDrop: '不记忆（仅计数提示）',
      indexSizeLabel: '索引条数上限',
      save: '保存',
      saved: '已保存',
      close: '关闭',
      enabledHint: '已开启：更早的轮次不进入后续模型上下文',
      disabledHint: '已关闭：不再裁剪后续轮次；会话提示词仍生效',
      trimHint: '保留 0 轮时只保留当前轮与轮次计数提示；旧轮次原文不会进入后续模型上下文，不会自动恢复，原始会话日志仍完整保留。会话提示词每轮显式注入。',
      loadFailed: '加载失败',
    };
    const en = {
      toggleLabel: 'Data saver',
      enableLabel: 'Enable Context Trim',
      settings: 'Settings',
      settingsTitle: 'Context Trim (stateless session)',
      promptLabel: 'SessionPrompt (injected per request)',
      promptPlaceholder: 'e.g. after each answer, append the key points to your notes (append-only, never re-read).',
      keepLabel: 'Keep recent turns',
      modeLabel: 'Older turns',
      modeIndex: 'Title index',
      modeDrop: 'Forget (count notice only)',
      indexSizeLabel: 'Index size cap',
      save: 'Save',
      saved: 'Saved',
      close: 'Close',
      enabledHint: 'On: older turns stay out of future model context',
      disabledHint: 'Off: no further turns are trimmed; SessionPrompt still applies',
      trimHint: 'Keep 0 leaves only the current turn and a turn-count notice. Older turn text stays out of future model context for good, while the raw session log stays intact. SessionPrompt is injected every request.',
      loadFailed: 'Failed to load',
    };

    // 按钮外观与 PTC 模式（AgentPresetSeat / AgentPresetComposerSeat 的 .seat）保持一致：
    // 未开启时为默认透明纯文本按钮（13px/500、高 28px）；开启时以蓝色文字 + 淡蓝底突出。
    const CSS = [
      '.context-trim-row{display:inline-flex;align-items:center;gap:2px;min-width:0;position:relative}',
      '.context-trim-chip{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:min(100%,240px);min-height:28px;padding:0 8px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-primary,#1a1a1a);font-family:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer}',
      '.context-trim-chip[data-variant="composer"]{max-width:220px;height:28px;padding:0 10px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.65))}',
      '.context-trim-chip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}',
      '.context-trim-chip:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4f6bed))}',
      '.context-trim-chip:disabled{color:var(--dsw-alias-label-quaternary,rgba(0,0,0,.35));cursor:default}',
      '.context-trim-chip[data-variant="composer"]:disabled{color:var(--dsw-alias-label-dimmed,rgba(0,0,0,.3))}',
      '.context-trim-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.context-trim-chip[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}',
      '.context-trim-chip[data-on="true"]:not(:disabled){color:var(--dsw-alias-state-business-primary,#4f6bed);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4f6bed) 10%,transparent)}',
      '.context-trim-chip[data-on="true"]:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4f6bed) 16%,transparent)}',
      '.context-trim-pop{position:fixed;inset:auto;margin:0;z-index:9500;box-sizing:border-box;width:min(380px,calc(100vw - 16px));max-height:min(72vh,600px);overflow:auto;display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:var(--dsw-radius-lg,12px);border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.25));background:var(--dsw-alias-surface-primary,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);box-shadow:0 12px 40px rgba(0,0,0,.22);font-family:inherit;font-size:13px;line-height:1.45;text-align:left}',
      '.context-trim-pop:focus{outline:none}',
      '.context-trim-pop-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;font-weight:600}',
      '.context-trim-pop-x{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.5));font-size:16px;line-height:1;cursor:pointer}',
      '.context-trim-pop-x:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#1a1a1a)}',
      '.context-trim-pop-x:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4f6bed))}',
      '.context-trim-switch-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-fill-tsp-secondary,rgba(127,127,127,.08))}',
      '.context-trim-switch-text{display:flex;flex-direction:column;gap:1px;min-width:0;font-size:12px}',
      '.context-trim-switch-sub{font-size:11px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.5))}',
      '.context-trim-switch{position:relative;flex:none;width:36px;height:20px;padding:0;border:none;border-radius:999px;background:var(--dsw-alias-fill-control,rgba(127,127,127,.35));cursor:pointer;transition:background .15s ease}',
      '.context-trim-switch[aria-checked="true"]{background:var(--dsw-alias-state-business-primary,#4f6bed)}',
      '.context-trim-switch:disabled{opacity:.5;cursor:default}',
      '.context-trim-switch:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4f6bed))}',
      '.context-trim-switch-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s ease}',
      '.context-trim-switch[aria-checked="true"]>.context-trim-switch-thumb{transform:translateX(16px)}',
      // 会话头不再套用 PTC 静态标签的灰底样式，沿用默认按钮；仅保留窄容器下与 PTC 标签一起隐藏。
      '@container (max-width:540px){.context-trim-row[data-variant="header"]>.context-trim-chip{display:none}}',
    ].join('\n');

    function ensureStyle() {
      try {
        if (typeof document === 'undefined') return undefined;
        let style = document.getElementById(STYLE_ID);
        const created = !style;
        if (!style) {
          style = document.createElement('style');
          style.id = STYLE_ID;
          document.head.appendChild(style);
        }
        if (style.textContent !== CSS) style.textContent = CSS;
        if (!created) return undefined;
        return () => {
          try {
            if (style.parentNode) style.parentNode.removeChild(style);
            else if (typeof style.remove === 'function') style.remove();
          } catch { /* 页面卸载时容器可能已不可用 */ }
        };
      } catch {
        // 样式注入失败时仍可退化为无 hover/焦点样式的按钮。
        return undefined;
      }
    }


    const S = {
      warn: { fontSize: 12, color: '#d33', cursor: 'help' },
      label: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, opacity: 0.9 },
      textarea: { minHeight: 96, resize: 'vertical', font: 'inherit', padding: 8, borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit' },
      controls: { display: 'flex', gap: 12, flexWrap: 'wrap' },
      number: { width: 90, padding: '4px 8px', borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit', font: 'inherit' },
      hint: { fontSize: 11, opacity: 0.55, lineHeight: 1.5 },
      footer: { display: 'flex', justifyContent: 'flex-end', gap: 8 },
      button: { padding: '6px 14px', borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' },
      primary: { padding: '6px 14px', borderRadius: 8, border: '1px solid transparent', background: 'var(--dsw-alias-brand-primary, #4f6bed)', color: '#fff', cursor: 'pointer', font: 'inherit' },
      error: { fontSize: 12, color: '#d33' },
    };

    function clampNumber(value, min, max, fallback) {
      if (typeof value === 'string' && value.trim() === '') return fallback;
      const parsed = Math.round(Number(value));
      if (!Number.isFinite(parsed)) return fallback;
      return Math.min(max, Math.max(min, parsed));
    }

    function draftFrom(settings) {
      return {
        prompt: settings.sessionPrompt ?? settings.systemPrompt ?? '',
        keep: String(settings.keepTurns),
        index: String(settings.indexSize),
        mode: settings.mode === 'drop' ? 'drop' : 'index',
      };
    }

    function ContextTrimControl(props) {
      const t = props.t;
      const variant = props.variant === 'composer' ? 'composer' : (props.variant === 'header' ? 'header' : 'hero');
      const injectedSessionId = typeof props.injectedSessionId === 'string' ? props.injectedSessionId : '';
      const sessionId = typeof props.sessionId === 'string' && props.sessionId.length > 0 ? props.sessionId : injectedSessionId;
      const rawSessionId = props.sessionId !== undefined ? props.sessionId : (injectedSessionId.length > 0 ? injectedSessionId : undefined);
      const useSessions = props.useSessions;
      const useSessionRetainInfo = props.useSessionRetainInfo;

      // 与 PTC 模式按钮相同的可见性（三处都由 dsh-client-ui-agent-preset 提供）：
      // hero 版 = AgentPresetSeat 的 main 判定；composer 版 = AgentPresetComposerSeat 的 offered 判定；
      // header 版 = AgentPresetLabel 的“已记录 preset 且 composer 不再提供选择”判定（对话开始后的静态标签）。
      const retain = typeof useSessionRetainInfo === 'function'
        ? useSessionRetainInfo((info) => (variant === 'hero'
          ? (rawSessionId === undefined || (info?.retainedBy?.mainView ?? 0) > 0)
          : (info?.retainedBy?.mainView ?? 0) > 0))
        : true;
      const headerFlags = typeof useSessions === 'function'
        ? useSessions((sessions) => {
          const values = sessions?.byId?.[sessionId]?.projectionValues;
          const blank = values?.sessionListMetadata?.blank;
          const selectable = values?.agentPresetSelectable === true;
          const offered = blank === false && selectable;
          const header = typeof values?.agentPreset === 'string' && !offered;
          return (offered ? '1' : '0') + (header ? '1' : '0');
        })
        : '00';
      const started = typeof headerFlags === 'string' && headerFlags.charAt(0) === '1';
      const lockedHeader = typeof headerFlags === 'string' && headerFlags.charAt(1) === '1';
      const hasSessionId = typeof sessionId === 'string' && sessionId.trim().length > 0;
      const visible = hasSessionId && (variant === 'hero'
        ? retain === true
        : variant === 'composer' ? retain === true && started : lockedHeader);

      const [settings, setSettings] = useState(null);
      const [limits, setLimits] = useState(null);
      const [open, setOpen] = useState(false);
      const [draft, setDraft] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [pos, setPos] = useState(null);
      const closeRef = useRef(null);
      const rootRef = useRef(null);
      const buttonRef = useRef(null);
      const panelRef = useRef(null);
      const sessionRef = useRef(sessionId);
      sessionRef.current = sessionId;

      useEffect(() => {
        // 切换会话：清空上一个会话的状态，避免请求失败时残留旧设置。
        setSettings(null);
        setLimits(null);
        setOpen(false);
        setDraft(null);
        setBusy(false);
        setError('');
        if (!visible) return undefined;
        let alive = true;
        requestJson('/dsh-context-trim/state?session=' + encodeURIComponent(sessionId))
          .then((payload) => {
            if (!alive) return;
            setSettings(payload.settings ?? null);
            setLimits(payload.limits ?? null);
          })
          .catch((loadError) => {
            if (!alive) return;
            setSettings(null);
            setLimits(null);
            setError(String(loadError?.message ?? loadError));
          });
        return () => { alive = false; };
      }, [sessionId, visible]);

      const persist = useCallback(async (next) => {
        const requested = typeof sessionId === 'string' ? sessionId : '';
        if (requested.trim().length === 0) return false;
        setBusy(true);
        setError('');
        try {
          const payload = await requestJson('/dsh-context-trim/state', {
            method: 'POST',
            body: JSON.stringify({ session: requested, settings: next }),
          });
          if (sessionRef.current !== requested) return false;
          setSettings(payload.settings ?? next);
          return true;
        } catch (saveError) {
          if (sessionRef.current !== requested) return false;
          setError(String(saveError?.message ?? saveError));
          return false;
        } finally {
          if (sessionRef.current === requested) setBusy(false);
        }
      }, [sessionId]);

      useEffect(() => {
        if (!open) return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            setOpen(false);
          }
        };
        const onPointerDown = (event) => {
          const target = event.target;
          if (!(target instanceof Node)) return;
          if (rootRef.current?.contains?.(target)) return;
          if (panelRef.current?.contains?.(target)) return;
          setOpen(false);
        };
        const place = () => {
          const button = buttonRef.current;
          const panel = panelRef.current;
          if (!button || !panel) return;
          const rect = button.getBoundingClientRect();
          const width = panel.offsetWidth;
          const height = panel.offsetHeight;
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const gap = 6;
          let left;
          let top;
          if (variant === 'composer') {
            left = Math.min(Math.max(8, rect.left), Math.max(8, vw - width - 8));
            top = rect.top - height - gap;
            if (top < 8) top = rect.bottom + gap;
          } else if (variant === 'header') {
            left = Math.min(Math.max(8, rect.right - width), Math.max(8, vw - width - 8));
            top = rect.bottom + gap;
            if (top + height > vh - 8) top = Math.max(8, rect.top - height - gap);
          } else {
            left = Math.min(Math.max(8, rect.left), Math.max(8, vw - width - 8));
            top = rect.bottom + gap;
            if (top + height > vh - 8) top = Math.max(8, rect.top - height - gap);
          }
          setPos({ left: Math.round(left), top: Math.round(top) });
        };
        window.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('mousedown', onPointerDown, true);
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        const panel = panelRef.current;
        if (panel && typeof panel.showPopover === 'function') {
          try { if (!panel.matches(':popover-open')) panel.showPopover(); } catch { /* fallback: 普通绝对/固定定位 */ }
        }
        place();
        const timer = window.setTimeout(() => { place(); panelRef.current?.focus?.(); }, 0);
        return () => {
          window.removeEventListener('keydown', onKeyDown, true);
          document.removeEventListener('mousedown', onPointerDown, true);
          window.removeEventListener('resize', place);
          window.removeEventListener('scroll', place, true);
          window.clearTimeout(timer);
          if (panel && typeof panel.hidePopover === 'function') {
            try { if (panel.matches(':popover-open')) panel.hidePopover(); } catch { /* ignore */ }
          }
        };
      }, [open, variant]);

      const shownRow = visible && (settings !== null || error.length > 0);
      useEffect(() => {
        // 空会话 hero 行的 heroOptions 容器自带 margin-left:auto（被推到最右）。
    // 上下文裁剪按钮需要紧跟在 PTC 模式之后，所以挂载时中和该容器，卸载时恢复。
        if (variant !== 'hero' || !shownRow) return undefined;
        const node = rootRef.current;
        if (node === null || typeof node.closest !== 'function') return undefined;
        const container = node.closest('[class*="heroOptions"]');
        if (container === null || !container.style) return undefined;
        const previous = container.style.marginLeft;
        container.style.marginLeft = '0';
        return () => {
          if (container.style.marginLeft === '0') container.style.marginLeft = previous;
        };
      }, [variant, shownRow, sessionId]);

      if (!visible) return null;
      if (!settings) {
        return error.length > 0
          ? h('div', { ref: rootRef, className: 'context-trim-row', 'data-plugin': 'dsh-context-trim', 'data-variant': variant, title: t('loadFailed') + ': ' + error },
            h('span', { style: S.warn, title: error }, '⚠'))
          : null;
      }

      const enabled = settings.enabled === true;
      const maxKeep = limits?.maxKeepTurns ?? 50;
      const maxIndex = limits?.maxIndexSize ?? 50;
      const field = (label, input) => h('label', { style: S.label }, h('span', null, label), input);
      const openDialog = () => {
        if (busy) return;
        setDraft(draftFrom(settings));
        setError('');
        setPos(null);
        setOpen(true);
      };
      const closeDialog = () => { setOpen(false); };
      const toggleEnabled = async () => {
        if (busy) return;
        await persist({ ...settings, enabled: !enabled });
      };
      const save = async () => {
        const current = draft ?? draftFrom(settings);
        const next = {
          ...settings,
          sessionPrompt: String(current.prompt ?? '').slice(0, 20000),
          keepTurns: clampNumber(current.keep, 0, maxKeep, settings.keepTurns),
          indexSize: clampNumber(current.index, 1, maxIndex, settings.indexSize),
          mode: current.mode === 'drop' ? 'drop' : 'index',
        };
        delete next.systemPrompt;
        if (await persist(next)) setOpen(false);
      };
      const updateDraft = (patch) => setDraft((current) => ({ ...(current ?? draftFrom(settings)), ...patch }));
      const shown = draft ?? draftFrom(settings);

      const labelText = t('toggleLabel');
      const chipChildren = h('span', { key: 'label', className: 'context-trim-label' }, labelText);
      return h('div', { ref: rootRef, className: 'context-trim-row', 'data-plugin': 'dsh-context-trim', 'data-variant': variant },
        h('button', {
          type: 'button',
          ref: buttonRef,
          className: 'context-trim-chip',
          'data-variant': variant,
          'data-on': enabled ? 'true' : 'false',
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': labelText,
          title: t(enabled ? 'enabledHint' : 'disabledHint'),
          disabled: busy,
          onClick: () => { if (open) closeDialog(); else openDialog(); },
        }, chipChildren),
        !open && error.length > 0 ? h('span', { style: S.warn, title: error }, '⚠') : null,
        open ? h('div', {
          ref: panelRef,
          className: 'context-trim-pop',
          popover: 'manual',
          style: pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' },
          role: 'dialog',
          'aria-label': t('settingsTitle'),
          tabIndex: -1,
        }, [
          h('div', { key: 'head', className: 'context-trim-pop-head' },
            h('span', null, t('settingsTitle')),
            h('button', { type: 'button', className: 'context-trim-pop-x', title: t('close'), 'aria-label': t('close'), onClick: closeDialog }, '×'),
          ),
          h('div', { key: 'switch', className: 'context-trim-switch-row' },
            h('span', { className: 'context-trim-switch-text' },
              h('span', null, t('enableLabel')),
              h('span', { className: 'context-trim-switch-sub' }, t(enabled ? 'enabledHint' : 'disabledHint')),
            ),
            h('button', {
              type: 'button',
              role: 'switch',
              className: 'context-trim-switch',
              'aria-checked': enabled ? 'true' : 'false',
              'aria-label': t('enableLabel'),
              disabled: busy,
              onClick: toggleEnabled,
            }, h('i', { className: 'context-trim-switch-thumb' })),
          ),
          field(t('promptLabel'), h('textarea', {
            style: S.textarea,
            value: shown.prompt,
            placeholder: t('promptPlaceholder'),
            maxLength: 20000,
            onChange: (event) => updateDraft({ prompt: event.target.value }),
          })),
          h('div', { style: S.controls },
            field(t('keepLabel'), h('input', {
              type: 'number',
              min: 0,
              max: maxKeep,
              style: S.number,
              value: shown.keep,
              onChange: (event) => updateDraft({ keep: event.target.value }),
            })),
            field(t('modeLabel'), h('select', {
              style: S.number,
              value: shown.mode,
              onChange: (event) => updateDraft({ mode: event.target.value }),
            },
              h('option', { value: 'index' }, t('modeIndex')),
              h('option', { value: 'drop' }, t('modeDrop')),
            )),
            shown.mode === 'drop' ? null : field(t('indexSizeLabel'), h('input', {
              type: 'number',
              min: 1,
              max: maxIndex,
              style: S.number,
              value: shown.index,
              onChange: (event) => updateDraft({ index: event.target.value }),
            })),
          ),
          h('div', { style: S.hint }, t('trimHint')),
          error.length > 0 ? h('div', { style: S.error }, error) : null,
          h('div', { style: S.footer },
            h('button', { type: 'button', style: S.button, ref: closeRef, onClick: closeDialog }, t('close')),
            h('button', { type: 'button', style: S.primary, disabled: busy, onClick: save }, t('save')),
          ),
        ]) : null,
      );
    }

    function buildPlugin() {
      return {
        inject: ['slots', 'locale'],
        apply(ctx) {
          ctx.effect(() => ensureStyle(), NS + ': styles');
          const locale = ctx.locale;
          const t = typeof locale?.bind === 'function' ? locale.bind(NS) : (key) => key;
          ctx.effect(() => {
            if (typeof locale?.register !== 'function') return undefined;
            try {
              return locale.register(NS, { zh, en });
            } catch {
              return undefined;
            }
          });
          ctx.effect(() => {
            const slots = ctx.slots;
            if (typeof slots?.inject !== 'function' || typeof slots?.register !== 'function') return undefined;
            const entries = [
              { name: HERO_SLOT, variant: 'hero', order: -1 },
              { name: COMPOSER_SLOT, variant: 'composer', order: 1 },
              { name: HEADER_SLOT, variant: 'header', order: -9 },
            ];
            const disposers = [];
            for (const entry of entries) {
              try {
                const dispose = slots.inject(entry.name, () => slots.register({
                  name: entry.name,
                  id: 'dsh-context-trim',
                  order: entry.order,
                  locale: NS,
                  inject: (sessionId) => ({ t, variant: entry.variant, injectedSessionId: typeof sessionId === 'string' ? sessionId : '' }),
                }, ContextTrimControl));
                if (typeof dispose === 'function') disposers.push(dispose);
              } catch {
                // 旧版本宿主可能没有目标槽位：保留另一个槽位的注册。
              }
            }
            return () => {
              for (const dispose of disposers.reverse()) {
                try { dispose(); } catch {}
              }
            };
          });
        },
      };
    }

    try {
      return buildPlugin();
    } catch {
      return { inject: [], apply() {} };
    }
  },
});
