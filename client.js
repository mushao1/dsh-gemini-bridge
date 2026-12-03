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
        cancel: 'Collapse', busy: 'Working…', waiting: 'Waiting for the command to finish; connection and generation waits have deadlines. If a session turn is running, DSH Stop stops that turn.', draftBusy: 'Send or clear the current draft before using Gemini controls.',
        questionRequired: 'Enter a question first.',
        tooLong: 'Maximum question length is 20,000 characters.',
        policy: 'Writing, research and complex plans: consult once using a minimal sanitized brief; the main model checks and integrates suggestions.',
        privacy: 'This question goes to Google Gemini. Do not include secrets or sensitive personal information.',
        statusHint: 'Shows the last real connection check and actual consultation; a saved switch alone is not proof.',
        checkDisclosure: 'Enable auto use also sends a random test marker to Google Gemini, not your conversation or files. The connection check waits at most 60s; read the command result for success or failure.',
        checking: 'Enabling and checking…',
        checkingHint: 'Saving the switch has a deadline, then a real round-trip check waits at most 60s. Only a matching reply passes; see the command result. No automatic resend.',
        checkResult: 'This session’s latest enable/check record (outcome at that time)',
        checkedOk: 'Passed', checkedFailed: 'Not completed (failed or not started)',
        checkLimit: 'Historical check result, not a live online indicator or proof that this task consulted Gemini.',
      },
      zh: {
        gemini: 'Gemini', pair: '本机绑定状态', enable: '开启自动咨询', disable: '关闭桥接',
        ask: '提问', prompt: '要发送给 Gemini 的问题', send: '发送问题',
        cancel: '收起', busy: '处理中…', waiting: '正在等待命令完成，连接和生成等待均有时限；若会话回合正在运行，可用 DSH 停止按钮停止该回合。', draftBusy: '请先发送或清空当前草稿，再使用 Gemini 按钮。',
        questionRequired: '请先输入问题。',
        tooLong: '问题最多 20,000 字符，请先精简。',
        policy: '写作、研究和复杂方案默认咨询一次，仅发必要的脱敏摘要；主模型检查整合，失败则独立继续。',
        privacy: '此问题将发送给 Google Gemini，请勿填写秘密或个人敏感信息。',
        statusHint: '查看最近真实收发检测和实际咨询记录；开关已保存不等于检测成功。',
        checkDisclosure: '点击开启也会向 Google Gemini 发送随机测试标记，不发送会话或文件；连通检测最多60秒，成功／失败以命令结果为准。',
        checking: '开启并验证中…',
        checkingHint: '正在保存开关（有时限），随后进行最多60秒真实往返检测。只有随机标记准确匹配才算成功；请查看命令结果，不自动重发。',
        checkResult: '本会话最近开启／检测记录（当时命令结果）',
        checkedOk: '成功', checkedFailed: '未完成（失败或未开始）',
        checkLimit: '这是检测时的历史结果，不是实时在线状态，也不证明当前任务已咨询 Gemini。',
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
      const [probeBaseline, setProbeBaseline] = React.useState(undefined);
      // Public Chat projection already pairs command/run and command/done; do not fold raw events.
      // Keep the latest control node so a later off/on invalidates an older check's badge.
      const lastControl = props.useChat?.(snapshot => {
        let latest;
        for (const node of snapshot.legacy?.nodes || []) {
          if (node.kind !== 'command' || !['gemini-on-check', 'gemini-check', 'gemini-on', 'gemini-off', 'gemini-unpair', 'gemini-pair'].includes(node.name)) continue;
          if (!latest || node.seq > latest.seq) latest = node;
        }
        return latest;
      });
      const probeResult = lastControl && ['gemini-on-check', 'gemini-check'].includes(lastControl.name) && lastControl.commandId !== probeBaseline ? lastControl.outcome : undefined;
      const locale = props.__geminiLocale;
      React.useEffect(() => locale.subscribe(() => refreshLocale(n => n + 1)), [locale]);
      const activeLocale = locale.getLocale().active.toLowerCase();
      const t = key => (activeLocale.startsWith('zh') ? dictionaries.zh : dictionaries.en)[key];
      const clear = !input.draft.trim() && input.attachmentIds.length === 0 && input.phase === 'plain';
      // submit() returns void; the input store owns the asynchronous command lifecycle.
      const busy = dispatching || ['adjudicating', 'submitting', 'sending'].includes(input.phase);
      // The public claim identifies the command, not its outcome. Plain phase is NOT success.
      const checking = busy && ['gemini-on-check', 'gemini-check'].includes(input.claim?.name);

      const run = (line, after) => {
        if (busy) return;
        if (!clear) { setMessage(t('draftBusy')); return; }
        setDispatching(true);
        setMessage('');
        try {
          // Reuse the registered DSH commands and ordinary submit pipeline; do not duplicate Host business logic.
          if (line === '/gemini-on-check' || line === '/gemini-check') setProbeBaseline(lastControl?.commandId);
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
        React.createElement('button', { key: 'pair', type: 'button', style: buttonStyle, disabled: busy, title: t('statusHint'), onClick: () => run('/gemini-status') }, t('pair')),
        React.createElement('button', { key: 'on', type: 'button', style: primaryStyle, disabled: busy, title: t('checkDisclosure'), onClick: () => run('/gemini-on-check') }, t('enable')),
        React.createElement('button', { key: 'off', type: 'button', style: mutedStyle, disabled: busy, onClick: () => run('/gemini-off') }, t('disable')),
        React.createElement('button', { key: 'ask', type: 'button', style: buttonStyle, disabled: busy, 'aria-expanded': asking, onClick: () => { setAsking(value => !value); setMessage(clear ? '' : t('draftBusy')); } }, t('ask')),
      ];

      return React.createElement('div', { 'data-gemini-bridge-bar': '', style: { display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, minWidth: 0, padding: '4px 8px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', font: 'inherit' } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
          React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, fontWeight: 600, marginRight: 2 } }, t('gemini')),
          ...controls,
          busy && React.createElement('span', { role: 'status', style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } }, t(checking ? 'checking' : 'busy')),
        ),
        React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11, maxWidth: 520, lineHeight: 1.5 } }, t('policy')),
        React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11, maxWidth: 520, lineHeight: 1.5 } }, t('checkDisclosure')),
        busy && React.createElement('span', { role: 'status', style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11, maxWidth: 520, lineHeight: 1.5 } }, t(checking ? 'checkingHint' : 'waiting')),
        !checking && !dispatching && probeResult && React.createElement('div', { role: 'status', 'data-gemini-check-result': probeResult.kind, style: { color: probeResult.kind === 'error' ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-primary)', fontSize: 12, maxWidth: 520, lineHeight: 1.5 } },
          `${t('checkResult')}：${t(probeResult.kind === 'success' ? 'checkedOk' : 'checkedFailed')}`,
          React.createElement('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, probeResult.text?.slice(0, 1000) || ''),
          React.createElement('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 } }, t('checkLimit')),
        ),
        asking && React.createElement('form', {
          style: { display: 'flex', flexDirection: 'column', gap: 6, padding: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)' },
          onSubmit: event => {
            event.preventDefault();
            const text = question.trim();
            if (!text) { setMessage(t('questionRequired')); return; }
            if (text.length > 20000) { setMessage(t('tooLong')); return; }
            run(`/gemini ${text}`, () => { setQuestion(''); setAsking(false); });
          },
        },
          React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 } }, t('privacy')),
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
