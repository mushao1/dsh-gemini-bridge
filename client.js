window.__ModuleLoader__.load({
  id: '@local/dsh-gemini-bridge',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-gemini-bridge-ui';

    const dictionaries = {
      en: {
        gemini: 'Gemini', pair: 'Pair tab', enable: 'Enable auto use', disable: 'Turn off',
        ask: 'Ask Gemini', prompt: 'Question to send to Gemini', send: 'Send question',
        cancel: 'Cancel', busy: 'Working…', draftBusy: 'Send or clear the current draft before using Gemini controls.',
        questionRequired: 'Enter a question first.',
      },
      'zh-CN': {
        gemini: 'Gemini', pair: '配对标签页', enable: '开启自动咨询', disable: '关闭桥接',
        ask: '提问', prompt: '要发送给 Gemini 的问题', send: '发送问题',
        cancel: '取消', busy: '处理中…', draftBusy: '请先发送或清空当前草稿，再使用 Gemini 按钮。',
        questionRequired: '请先输入问题。',
      },
    };

    function ButtonBar(props) {
      const input = props.useInput();
      const { inputActions } = props;
      const [, refreshLocale] = React.useState(0);
      const [asking, setAsking] = React.useState(false);
      const [question, setQuestion] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState('');
      const locale = props.__geminiLocale;
      React.useEffect(() => locale.subscribe(() => refreshLocale(n => n + 1)), [locale]);
      const t = locale.bind(NS);
      const clear = !input.draft.trim() && input.attachmentIds.length === 0 && input.phase === 'plain';

      const run = (line, after) => {
        if (busy) return;
        if (!clear) { setMessage(t('draftBusy')); return; }
        setBusy(true);
        setMessage('');
        try {
          // Reuse the registered DSH commands and ordinary submit pipeline; do not duplicate Host business logic.
          inputActions.setDraft(line);
          inputActions.submit();
          after?.();
        } catch (error) {
          setMessage(error?.message || String(error));
        } finally {
          setBusy(false);
        }
      };

      const buttonStyle = { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8, padding: '5px 9px', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 12, cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.55 : 1 };
      const primaryStyle = { ...buttonStyle, borderColor: 'var(--dsw-alias-brand-primary)' };
      const mutedStyle = { ...buttonStyle, color: 'var(--dsw-alias-label-secondary)' };
      const controls = [
        h('button', { key: 'pair', type: 'button', style: buttonStyle, disabled: busy, onClick: () => run('/gemini-pair') }, t('pair')),
        h('button', { key: 'on', type: 'button', style: primaryStyle, disabled: busy, onClick: () => run('/gemini-on') }, t('enable')),
        h('button', { key: 'off', type: 'button', style: mutedStyle, disabled: busy, onClick: () => run('/gemini-off') }, t('disable')),
        h('button', { key: 'ask', type: 'button', style: buttonStyle, disabled: busy, 'aria-expanded': asking, onClick: () => { setAsking(value => !value); setMessage(clear ? '' : t('draftBusy')); } }, t('ask')),
      ];

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, color: 'var(--dsw-alias-label-primary)', font: 'inherit' } },
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
          h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, fontWeight: 600, marginRight: 2 } }, t('gemini')),
          ...controls,
        ),
        asking && h('form', {
          style: { display: 'flex', flexDirection: 'column', gap: 6, padding: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)' },
          onSubmit: event => {
            event.preventDefault();
            const text = question.trim();
            if (!text) { setMessage(t('questionRequired')); return; }
            if (text.length > 20000) { setMessage('Maximum question length is 20,000 characters.'); return; }
            run(`/gemini ${text}`, () => { setQuestion(''); setAsking(false); });
          },
        },
          h('label', { htmlFor: 'dgb-question', style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } }, t('prompt')),
          h('textarea', { id: 'dgb-question', style: { width: '100%', boxSizing: 'border-box', resize: 'vertical', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 7, padding: 7, background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13 }, value: question, maxLength: 20000, rows: 2, onChange: event => setQuestion(event.target.value), autoComplete: 'off' }),
          h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
            h('button', { type: 'submit', style: primaryStyle, disabled: busy || !clear }, busy ? t('busy') : t('send')),
            h('button', { type: 'button', style: mutedStyle, onClick: () => { setAsking(false); setMessage(''); } }, t('cancel')),
          ),
        ),
        message && h('div', { role: 'status', style: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 12 } }, message),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const locale = ctx.get('locale');
        if (!locale) throw new Error('DSH locale service is unavailable.');
        const disposeEn = locale.register(NS, 'en', dictionaries.en);
        const disposeZh = locale.register(NS, 'zh-CN', dictionaries['zh-CN']);
        const t = locale.bind(NS);
        ctx.effect(() => () => {
          disposeZh();
          disposeEn();
        });
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'dsh-gemini-bridge-controls', order: 5, label: () => t('gemini'),
        }, props => h(ButtonBar, { ...props, __geminiLocale: locale })));
      },
    };
  },
});
