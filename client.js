window.__ModuleLoader__.load({
  id: '@local/dsh-gemini-bridge',
  factory(require) {
    const imported = require('react');
    // The browser table may hand back the CommonJS namespace ({ default: React, ...React });
    // spreading keeps createElement/hooks on the component whether or not it does.
    const React = typeof imported.createElement === 'function' ? imported : { ...imported, ...imported?.default };
    const dictionaries = {
      en: {
        gemini: 'Gemini', pair: 'Local binding', enable: 'Enable auto use', disable: 'Turn off',
        ask: 'Ask Gemini', prompt: 'Question to send to Gemini', send: 'Send question',
        cancel: 'Cancel', busy: 'Working…', draftBusy: 'Send or clear the current draft before using Gemini controls.',
        questionRequired: 'Enter a question first.',
      },
      zh: {
        gemini: 'Gemini', pair: '本机绑定状态', enable: '开启自动咨询', disable: '关闭桥接',
        ask: '提问', prompt: '要发送给 Gemini 的问题', send: '发送问题',
        cancel: '取消', busy: '处理中…', draftBusy: '请先发送或清空当前草稿，再使用 Gemini 按钮。',
        questionRequired: '请先输入问题。',
      },
    };

    function ButtonBar(props) {
      // Standard Session hooks are selector hooks, exactly like the host composer's
      // `useInput(state => state)`; calling them without a selector throws inside
      // useSyncExternalStore and the renderer blanks the whole dock entry.
      const input = props.useInput(state => state);
      const { inputActions } = props;
      const [, refreshLocale] = React.useState(0);
      const [asking, setAsking] = React.useState(false);
      const [question, setQuestion] = React.useState('');
      const [dispatching, setDispatching] = React.useState(false);
      const [message, setMessage] = React.useState('');
      const locale = props.__geminiLocale;
      React.useEffect(() => locale.subscribe(() => refreshLocale(n => n + 1)), [locale]);
      const activeLocale = locale.getLocale().active.toLowerCase();
      const t = key => (activeLocale.startsWith('zh') ? dictionaries.zh : dictionaries.en)[key];
      const clear = !input.draft.trim() && input.attachmentIds.length === 0 && input.phase === 'plain';
      // submit() returns void; the input store owns the asynchronous command lifecycle.
      const busy = dispatching || ['adjudicating', 'submitting', 'sending'].includes(input.phase);

      const run = (line, after) => {
        if (busy) return;
        if (!clear) { setMessage(t('draftBusy')); return; }
        setDispatching(true);
        setMessage('');
        try {
          // Reuse the registered DSH commands and ordinary submit pipeline; do not duplicate Host business logic.
          inputActions.setDraft(line);
          inputActions.submit();
          after?.();
        } catch (error) {
          setMessage(error?.message || String(error));
        } finally {
          setDispatching(false);
        }
      };

      const buttonStyle = { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8, padding: '5px 9px', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 12, cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.55 : 1 };
      const primaryStyle = { ...buttonStyle, borderColor: 'var(--dsw-alias-brand-primary)' };
      const mutedStyle = { ...buttonStyle, color: 'var(--dsw-alias-label-secondary)' };
      const controls = [
        React.createElement('button', { key: 'pair', type: 'button', style: buttonStyle, disabled: busy, onClick: () => run('/gemini-status') }, t('pair')),
        React.createElement('button', { key: 'on', type: 'button', style: primaryStyle, disabled: busy, onClick: () => run('/gemini-on') }, t('enable')),
        React.createElement('button', { key: 'off', type: 'button', style: mutedStyle, disabled: busy, onClick: () => run('/gemini-off') }, t('disable')),
        React.createElement('button', { key: 'ask', type: 'button', style: buttonStyle, disabled: busy, 'aria-expanded': asking, onClick: () => { setAsking(value => !value); setMessage(clear ? '' : t('draftBusy')); } }, t('ask')),
      ];

      return React.createElement('div', { 'data-gemini-bridge-bar': '', style: { display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, minWidth: 0, padding: '4px 8px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', font: 'inherit' } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
          React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, fontWeight: 600, marginRight: 2 } }, t('gemini')),
          ...controls,
          busy && React.createElement('span', { role: 'status', style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } }, t('busy')),
        ),
        asking && React.createElement('form', {
          style: { display: 'flex', flexDirection: 'column', gap: 6, padding: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)' },
          onSubmit: event => {
            event.preventDefault();
            const text = question.trim();
            if (!text) { setMessage(t('questionRequired')); return; }
            if (text.length > 20000) { setMessage('Maximum question length is 20,000 characters.'); return; }
            run(`/gemini ${text}`, () => { setQuestion(''); setAsking(false); });
          },
        },
          React.createElement('label', { htmlFor: 'dgb-question', style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } }, t('prompt')),
          React.createElement('textarea', { id: 'dgb-question', style: { width: '100%', boxSizing: 'border-box', resize: 'vertical', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 7, padding: 7, background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13 }, value: question, maxLength: 20000, rows: 2, onChange: event => setQuestion(event.target.value), autoComplete: 'off' }),
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
            React.createElement('button', { type: 'submit', style: primaryStyle, disabled: busy || !clear }, busy ? t('busy') : t('send')),
            React.createElement('button', { type: 'button', style: mutedStyle, onClick: () => { setAsking(false); setMessage(''); } }, t('cancel')),
          ),
        ),
        message && React.createElement('div', { role: 'status', style: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 12 } }, message),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const locale = ctx.get('locale');
        if (!locale) throw new Error('DSH locale service is unavailable.');
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'dsh-gemini-bridge-controls', order: 5,
          label: () => locale.getLocale().active.toLowerCase().startsWith('zh') ? dictionaries.zh.gemini : dictionaries.en.gemini,
        }, props => React.createElement(ButtonBar, { ...props, __geminiLocale: locale })));
      },
    };
  },
});
