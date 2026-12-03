window.__ModuleLoader__.load({
  id: '@local/dsh-gemini-bridge',
  factory(require) {
    const imported = require('react');
    // The browser table may hand back the CommonJS namespace ({ default: React, ...React });
    // spreading keeps createElement/hooks on the component whether or not it does.
    const React = typeof imported.createElement === 'function' ? imported : { ...imported, ...imported?.default };
    const dictionaries = {
      en: {
        gemini: 'Gemini', pair: 'Status', enable: 'Enable auto use', disable: 'Turn off',
        ask: 'Ask Gemini', prompt: 'Question to send to Gemini', send: 'Send question',
        cancel: 'Collapse', busy: 'Working…', waiting: 'Waiting for the command to finish; connection and generation waits have deadlines. If a session turn is running, DSH Stop stops that turn.', draftBusy: 'Send or clear the current draft before using Gemini controls.',
        questionRequired: 'Enter a question first.',
        help: 'Info', helpPolicy: 'How collaboration works', helpConnection: 'Connection & checks',
        helpStatus: 'This panel shows command records, not live online status. Status retrieves the latest local record.',
        helpAuto: 'This computer connects automatically; no pairing or browser-side connect button is needed.',
        details: 'Full details', dismiss: 'Dismiss', statusResult: 'Local status snapshot', statusOk: 'Retrieved', statusFailed: 'Could not retrieve',
        statusLimit: 'Snapshot when requested; use Status to retrieve a fresh record.',
        promptPlaceholder: 'Question and relevant context…', shortcut: 'Ctrl / ⌘ + Enter to send',
        draftHint: 'Keep the main composer clear of drafts and attachments before sending.',
        policy: 'Writing, research and complex plans: share the full relevant context with Gemini; answer depth and length follow the task.',
        privacy: 'The question and materials you provide will be sent to Google Gemini.',
        statusHint: 'Shows the last real connection check and actual consultation; a saved switch alone is not proof.',
        checkDisclosure: 'Enabling sends a random test marker to Google Gemini (not your conversation or files); the check itself waits up to 60s.',
        checking: 'Enabling and checking…',
        waitTitle: 'Waiting for the connection check', waitElapsed: 'Waited {seconds}s',
        waitDetail: 'Waiting for the actual command result. The result appears here automatically; do not click again.',
        waitSlow: 'Still waiting for the command result. Saving settings and checking the connection can take a while.',
        waitUnconfirmed: 'The check has not been confirmed as started. See the command record; a later result will still appear here.',
        checkingHint: 'Saving the switch has a deadline, then a real round-trip check waits at most 60s. Only a matching reply passes; see the command result. No automatic resend.',
        checkResult: 'Last check in this session',
        checkedOk: 'Passed', checkedFailed: 'Not completed',
        checkLimit: 'Historical check result only — not live status or proof of consultation for this task.',
      },
      zh: {
        gemini: 'Gemini', pair: '查看状态', enable: '开启自动咨询', disable: '关闭',
        ask: '提问', prompt: '要发送给 Gemini 的问题', send: '发送问题',
        cancel: '收起', busy: '处理中…', waiting: '正在等待命令完成，连接和生成等待均有时限；若会话回合正在运行，可用 DSH 停止按钮停止该回合。', draftBusy: '请先发送或清空当前草稿，再使用 Gemini 按钮。',
        questionRequired: '请先输入问题。',
        help: '说明', helpPolicy: '协作方式', helpConnection: '连接与检测',
        helpStatus: '本栏显示命令记录，不显示实时在线状态；查看状态可读取本机最新记录。',
        helpAuto: '本机自动连接，无需配对或点击浏览器中的连接按钮。',
        details: '完整详情', dismiss: '隐藏', statusResult: '本机状态快照', statusOk: '读取完成', statusFailed: '读取失败',
        statusLimit: '这是查询时的记录，再点查看状态可读取最新状态。',
        promptPlaceholder: '输入问题及需要 Gemini 了解的背景材料…', shortcut: 'Ctrl / ⌘ + Enter 发送',
        draftHint: '发送前请保持主输入框没有草稿或附件。',
        policy: '写作、研究和复杂方案默认咨询 Gemini，充分提供任务所需的相关材料，回答深度与篇幅按任务需要决定。',
        privacy: '你填写的问题和材料将发送给 Google Gemini。',
        statusHint: '查看最近真实收发检测和实际咨询记录；开关已保存不等于检测成功。',
        checkDisclosure: '开启时向 Google Gemini 发送随机测试标记（不发送会话或文件），检测本身最多等待60秒。',
        checking: '开启并验证中…',
        waitTitle: '正在等待连接检测结果', waitElapsed: '已等待 {seconds} 秒',
        waitDetail: '正在等待命令返回真实结果，完成后会自动显示，请勿重复点击。',
        waitSlow: '仍在等待命令返回结果，保存开关和检测连接可能需要一些时间。',
        waitUnconfirmed: '尚未确认检测已启动，请查看命令记录；后续返回的结果仍会显示在这里。',
        checkingHint: '正在保存开关（有时限），随后进行最多60秒真实往返检测。只有随机标记准确匹配才算成功；请查看命令结果，不自动重发。',
        checkResult: '本会话最近检测',
        checkedOk: '通过', checkedFailed: '未完成',
        checkLimit: '仅反映当时检测结果，不代表实时在线或当前任务已咨询。',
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
      const [probeLaunch, setProbeLaunch] = React.useState(undefined);
      const [waitClock, setWaitClock] = React.useState({ at: 0, now: 0 });
      const [dismissedIds, setDismissedIds] = React.useState([]);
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
      const lastStatus = props.useChat?.(snapshot => {
        let latest;
        for (const node of snapshot.legacy?.nodes || []) {
          if (node.kind === 'command' && node.name === 'gemini-status' && (!latest || node.seq > latest.seq)) latest = node;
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
      const inputBusy = dispatching || ['adjudicating', 'submitting', 'sending'].includes(input.phase);
      const checkNames = ['gemini-on-check', 'gemini-check'];
      const newerControl = lastControl && lastControl.commandId !== probeBaseline ? lastControl : undefined;
      const pendingCheck = newerControl && checkNames.includes(lastControl.name) && !lastControl.outcome;
      const superseded = ['gemini-off', 'gemini-unpair', 'gemini-pair', 'gemini-on'].includes(input.claim?.name);
      // The command projection remains pending even after the composer returns to plain.
      // A local click bridges the gap before the first command node arrives.
      const checking = !superseded && !!(pendingCheck || (inputBusy && checkNames.includes(input.claim?.name)) || (probeLaunch && !newerControl));
      const busy = inputBusy || checking;
      const elapsed = Math.max(0, Math.floor((waitClock.now - waitClock.at) / 1000));
      React.useEffect(() => {
        if (!checking) return;
        const at = probeLaunch?.at ?? Date.now();
        const tick = () => setWaitClock({ at, now: Date.now() });
        tick();
        const timer = setInterval(tick, 1000);
        document.addEventListener('visibilitychange', tick);
        return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
      }, [checking, probeLaunch?.at, pendingCheck ? lastControl.commandId : undefined]);
      React.useEffect(() => {
        if (probeLaunch && (superseded || (newerControl && !pendingCheck))) setProbeLaunch(undefined);
      }, [probeLaunch, superseded, newerControl?.commandId, pendingCheck]);
      React.useEffect(() => {
        // Admission may fail before a command node exists. Stop only the local waiting
        // indicator after a settled input; never time out a real pending command here.
        if (!probeLaunch || newerControl || inputBusy || input.claim || input.phase !== 'plain') return;
        const timer = setTimeout(() => {
          setProbeLaunch(undefined);
          setMessage(t('waitUnconfirmed'));
        }, 3000);
        return () => clearTimeout(timer);
      }, [probeLaunch, newerControl?.commandId, inputBusy, input.claim, input.phase, activeLocale]);

      const run = (line, after) => {
        if (busy && !(['/gemini-off', '/gemini-status'].includes(line) && !inputBusy)) return;
        if (!clear) { setMessage(t('draftBusy')); return; }
        setDispatching(true);
        setMessage('');
        try {
          // Reuse the registered DSH commands and ordinary submit pipeline; do not duplicate Host business logic.
          if (line === '/gemini-on-check' || line === '/gemini-check') {
            setProbeBaseline(lastControl?.commandId);
            const at = Date.now();
            setProbeLaunch({ at });
            setWaitClock({ at, now: at });
          }
          inputActions.setDraft(line);
          inputActions.submit();
          after?.();
        } catch (error) {
          setProbeLaunch(undefined);
          setMessage(error?.message || String(error));
        } finally {
          setDispatching(false);
        }
      };

      const h = React.createElement;
      const css = `
[data-gemini-bridge-bar]{display:flex;flex-direction:column;gap:8px;width:fit-content;max-width:100%;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit}
[data-gemini-bridge-bar] *{box-sizing:border-box}
.dgb-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.dgb-brand{font-size:13px;font-weight:650;letter-spacing:-.2px;margin-right:6px;padding-right:12px;border-right:1px solid var(--dsw-alias-border-l1)}
.dgb-btn{display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;padding:5px 9px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1.4;cursor:pointer;white-space:nowrap}
.dgb-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}
.dgb-btn:disabled{opacity:.5;cursor:wait}
.dgb-btn-primary{border-color:var(--dsw-alias-brand-primary);font-weight:600}
.dgb-btn-ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
.dgb-btn[aria-expanded="true"]{border-color:var(--dsw-alias-brand-primary)}
.dgb-btn:focus-visible,.dgb-textarea:focus-visible,.dgb-details>summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dgb-meta{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dgb-disclosure{max-width:540px;margin:0;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.dgb-panel{width:100%;max-width:540px;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-left:3px solid var(--dsw-alias-brand-primary);border-radius:8px;background:var(--dsw-alias-bg-base)}
.dgb-panel-warn{border-left-color:var(--dsw-alias-state-warn-primary)}
.dgb-panel-title{font-size:12px;line-height:1.5;font-weight:600}
.dgb-panel-warn .dgb-panel-title{color:var(--dsw-alias-state-warn-primary)}
.dgb-result-preview{margin:6px 0;font-size:12px;line-height:1.5;overflow-wrap:anywhere;white-space:pre-wrap}
.dgb-details{max-width:540px;min-width:0;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dgb-details>summary{width:fit-content;border-radius:4px;cursor:pointer;padding:3px 0;line-height:1.5}
.dgb-detail-body{margin:6px 0 8px;max-height:180px;overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-primary)}
.dgb-help-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:12px;padding-top:8px}
.dgb-help-grid p{margin:4px 0;line-height:1.6}
.dgb-textarea{width:100%;min-width:0;box-sizing:border-box;resize:vertical;padding:9px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.5}
.dgb-form{display:flex;flex-direction:column;gap:8px}
.dgb-form-footer{justify-content:space-between}
.dgb-warning{max-width:540px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-left:3px solid var(--dsw-alias-state-warn-primary);border-radius:6px;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
@supports(background:color-mix(in srgb,currentColor 10%,transparent)){.dgb-btn-primary{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,var(--dsw-alias-bg-base))}.dgb-btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,var(--dsw-alias-bg-base))}}
@keyframes dgb-wait-spin{to{transform:rotate(360deg)}}@keyframes dgb-wait-slide{from{transform:translateX(-100%)}to{transform:translateX(340%)}}
.dgb-wait-spinner{display:inline-block;width:14px;height:14px;border-radius:50%;border:2px solid var(--dsw-alias-brand-primary);border-right-color:transparent;flex-shrink:0;animation:dgb-wait-spin .9s linear infinite}
.dgb-wait-track{height:4px;margin:9px 0 7px;overflow:hidden;border-radius:4px;background:var(--dsw-alias-border-l1)}
.dgb-wait-bar{width:30%;height:100%;border-radius:4px;background:var(--dsw-alias-brand-primary);animation:dgb-wait-slide 1.7s ease-in-out infinite}
@media(prefers-reduced-motion:reduce){.dgb-wait-spinner,.dgb-wait-bar{animation:none!important}.dgb-wait-spinner{border-right-color:var(--dsw-alias-brand-primary);opacity:.7}.dgb-wait-bar{width:100%;opacity:.45}}
`;
      const statusVisible = lastStatus && (!lastControl || lastStatus.seq > lastControl.seq);
      const resultPanel = (node, value, isStatus = false) => {
        if (checking || dispatching || !node || !value || dismissedIds.includes(node.commandId)) return null;
        const text = typeof value.text === 'string' ? value.text : '';
        const long = text.length > 150 || text.split('\n').length > 2;
        const preview = long ? text.slice(0, 150).trimEnd() + '…' : text;
        const title = t(isStatus ? 'statusResult' : 'checkResult');
        const outcome = t(isStatus ? (value.kind === 'success' ? 'statusOk' : 'statusFailed') : (value.kind === 'success' ? 'checkedOk' : 'checkedFailed'));
        return h('div', { key: node.commandId, 'data-gemini-check-result': isStatus ? undefined : value.kind, 'data-gemini-status-result': isStatus ? value.kind : undefined, className: `dgb-panel${value.kind === 'error' ? ' dgb-panel-warn' : ''}` },
          h('div', { className: 'dgb-row' },
            h('span', { role: 'status', className: 'dgb-panel-title' }, `${title}：${outcome}`),
            button('dismiss', t('dismiss'), () => setDismissedIds(ids => [...ids.slice(-7), node.commandId]), false, { className: 'dgb-btn dgb-btn-ghost', style: { marginLeft: 'auto', padding: '2px 6px' }, 'aria-label': `${t('dismiss')} · ${title}` }),
          ),
          text && h('div', { className: 'dgb-result-preview' }, preview),
          h('div', { className: 'dgb-meta', 'data-gemini-result-limit': '' }, t(isStatus ? 'statusLimit' : 'checkLimit')),
          long && h('details', { key: node.commandId, className: 'dgb-details', 'data-gemini-result-details': '' },
            h('summary', null, t('details')),
            h('div', { className: 'dgb-detail-body' }, text),
          ),
        );
      };
      const sendQuestion = () => {
        if (busy) return;
        const text = question.trim();
        if (!text) { setMessage(t('questionRequired')); return; }
        run(`/gemini ${text}`, () => { setQuestion(''); setAsking(false); });
      };
      const button = (key, text, onClick, disabled, extra = {}) => h('button', {
        key, type: 'button', className: 'dgb-btn', onClick, disabled, ...extra,
      }, text);
      return h('div', { 'data-gemini-bridge-bar': '' },
        h('style', null, css),
        h('div', { className: 'dgb-row', 'data-gemini-actions': '' },
          h('span', { className: 'dgb-brand' }, t('gemini')),
          button('on', t(checking ? 'checking' : 'enable'), () => run('/gemini-on-check'), busy, { className: 'dgb-btn dgb-btn-primary', title: t('checkDisclosure') }),
          button('ask', t('ask'), () => { setAsking(value => !value); setMessage(''); }, busy, { 'aria-expanded': asking }),
          button('status', t('pair'), () => run('/gemini-status'), inputBusy, { className: 'dgb-btn dgb-btn-ghost', title: t('statusHint') }),
          button('off', t('disable'), () => run('/gemini-off'), inputBusy, { className: 'dgb-btn dgb-btn-ghost' }),
          inputBusy && !checking && h('span', { role: 'status', className: 'dgb-meta' }, t('busy')),
        ),
        h('p', { className: 'dgb-disclosure', 'data-gemini-disclosure': '' }, t('checkDisclosure')),
        checking && h('div', { 'data-gemini-check-waiting': '', 'aria-busy': true, className: 'dgb-panel' },
          h('div', { className: 'dgb-row' },
            h('span', { className: 'dgb-wait-spinner', 'aria-hidden': true }),
            h('span', { role: 'status', 'aria-live': 'polite', className: 'dgb-panel-title' }, t('waitTitle')),
            h('span', { 'aria-hidden': true, 'data-gemini-wait-elapsed': '', className: 'dgb-meta', style: { marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' } }, t('waitElapsed').replace('{seconds}', elapsed)),
          ),
          h('div', { role: 'progressbar', 'aria-label': t('waitTitle'), className: 'dgb-wait-track' }, h('div', { className: 'dgb-wait-bar' })),
          h('div', { className: 'dgb-meta' }, t(elapsed >= 30 ? 'waitSlow' : 'waitDetail')),
        ),
        inputBusy && !checking && h('div', { className: 'dgb-meta' }, t('waiting')),
        resultPanel(lastControl, probeResult),
        statusVisible && resultPanel(lastStatus, lastStatus.outcome, true),
        asking && h('form', { className: 'dgb-panel dgb-form', onSubmit: event => { event.preventDefault(); sendQuestion(); } },
          h('div', { className: 'dgb-row' }, h('label', { htmlFor: 'dgb-question', className: 'dgb-panel-title' }, t('prompt'))),
          h('div', { className: 'dgb-meta' }, t('privacy')),
          h('textarea', { id: 'dgb-question', className: 'dgb-textarea', value: question, placeholder: t('promptPlaceholder'), rows: 3, autoComplete: 'off',
            onChange: event => { setQuestion(event.target.value); setMessage(''); },
            onKeyDown: event => { if (!event.isComposing && !event.nativeEvent?.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter' && !busy && clear) { event.preventDefault(); sendQuestion(); } },
          }),
          !clear && h('div', { className: 'dgb-meta' }, t('draftHint')),
          h('div', { className: 'dgb-row dgb-form-footer' },
            h('span', { className: 'dgb-meta' }, t('shortcut')),
            h('div', { className: 'dgb-row' },
              button('collapse', t('cancel'), () => { setAsking(false); setMessage(''); }, false, { className: 'dgb-btn dgb-btn-ghost' }),
              h('button', { type: 'submit', className: 'dgb-btn dgb-btn-primary', disabled: busy || !clear || !question.trim() }, t('send')),
            ),
          ),
        ),
        message && h('div', { role: 'status', className: 'dgb-warning' }, message),
        h('details', { className: 'dgb-details', 'data-gemini-help': '' },
          h('summary', null, t('help')),
          h('div', { className: 'dgb-help-grid' },
            h('section', null, h('strong', { className: 'dgb-panel-title' }, t('helpPolicy')), h('p', null, t('policy')), h('p', null, t('privacy'))),
            h('section', null, h('strong', { className: 'dgb-panel-title' }, t('helpConnection')), h('p', null, t('helpAuto')), h('p', null, t('helpStatus')), h('p', null, t('checkingHint'))),
          ),
        ),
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
