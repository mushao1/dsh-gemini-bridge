window.__ModuleLoader__.load({
  id: '@local/dsh-gemini-bridge',
  factory(require) {
    const React = require('react');
    const styles = require('styles');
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

      const controls = [
        h('button', { key: 'pair', type: 'button', className: 'dgb-button', disabled: busy, onClick: () => run('/gemini-pair') }, t('pair')),
        h('button', { key: 'on', type: 'button', className: 'dgb-button dgb-primary', disabled: busy, onClick: () => run('/gemini-on') }, t('enable')),
        h('button', { key: 'off', type: 'button', className: 'dgb-button dgb-muted', disabled: busy, onClick: () => run('/gemini-off') }, t('disable')),
        h('button', { key: 'ask', type: 'button', className: 'dgb-button', disabled: busy, 'aria-expanded': asking, onClick: () => { setAsking(value => !value); setMessage(clear ? '' : t('draftBusy')); } }, t('ask')),
      ];

      return h('div', { className: 'dgb-root' },
        h('div', { className: 'dgb-row' },
          h('span', { className: 'dgb-title' }, t('gemini')),
          ...controls,
        ),
        asking && h('form', {
          className: 'dgb-ask',
          onSubmit: event => {
            event.preventDefault();
            const text = question.trim();
            if (!text) { setMessage(t('questionRequired')); return; }
            if (text.length > 20000) { setMessage('Maximum question length is 20,000 characters.'); return; }
            run(`/gemini ${text}`, () => { setQuestion(''); setAsking(false); });
          },
        },
          h('label', { className: 'dgb-label', htmlFor: 'dgb-question' }, t('prompt')),
          h('textarea', { id: 'dgb-question', className: 'dgb-textarea', value: question, maxLength: 20000, rows: 2, onChange: event => setQuestion(event.target.value), autoComplete: 'off' }),
          h('div', { className: 'dgb-actions' },
            h('button', { type: 'submit', className: 'dgb-button dgb-primary', disabled: busy || !clear }, busy ? t('busy') : t('send')),
            h('button', { type: 'button', className: 'dgb-button dgb-muted', onClick: () => { setAsking(false); setMessage(''); } }, t('cancel')),
          ),
        ),
        message && h('div', { className: 'dgb-message', role: 'status' }, message),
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
        const disposeStyle = styles.insert(`
          .dgb-root { display:flex; flex-direction:column; gap:6px; min-width:0; color:var(--dsw-alias-label-primary); font:inherit; }
          .dgb-row,.dgb-actions { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
          .dgb-title { color:var(--dsw-alias-label-secondary); font-size:12px; font-weight:600; margin-right:2px; }
          .dgb-button { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:5px 9px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; line-height:1.3; cursor:pointer; }
          .dgb-button:hover:not(:disabled) { border-color:var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); }
          .dgb-button:focus-visible,.dgb-textarea:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
          .dgb-button:disabled { opacity:.5; cursor:not-allowed; }
          .dgb-primary { border-color:var(--dsw-alias-brand-primary); }
          .dgb-muted { color:var(--dsw-alias-label-secondary); }
          .dgb-ask { display:flex; flex-direction:column; gap:6px; padding:8px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-1); }
          .dgb-label { color:var(--dsw-alias-label-secondary); font-size:12px; }
          .dgb-textarea { width:100%; box-sizing:border-box; resize:vertical; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; padding:7px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; }
          .dgb-message { color:var(--dsw-alias-state-warn-primary); font-size:12px; }
        `);
        ctx.effect(() => () => {
          disposeStyle?.();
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
