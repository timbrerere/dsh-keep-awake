/**
 * Browser half of `dsh-keep-awake`: the row's configuration page on
 * **Plugins** → `dsh-keep-awake` → **Configure**.
 *
 * The form reads the row's live Host configuration through `configForms` and
 * writes one field at a time; the Host applies volatile changes in place, so a
 * new policy takes effect without restarting the plugin.
 */

window.__ModuleLoader__.load({
  id: 'dsh-keep-awake',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this bundle. */
    const NS = 'keep-awake'
    /** Profile entry id of the row, also the settings namespace. */
    const ENTRY = 'dsh-keep-awake'
    /** The row id as the bundle patch declares it. */
    const ROW_ID = 'dsh-keep-awake'

    const zh = {
      summary: '任务运行时阻止系统休眠与锁屏',
      loading: '正在读取配置…',
      unavailable: '当前 Host 不提供这项配置。',
      modeLabel: '保持唤醒',
      modeHint: '选择电脑在 DSH 运行期间如何保持唤醒。',
      modeOff: '关闭',
      modeOffDesc: '不使用唤醒请求，系统按电源计划照常休眠。',
      modeWorking: '任务运行时',
      modeWorkingDesc: '有任务在跑时阻止休眠、关闭显示器与锁屏，空闲后自动释放。',
      modeAlways: '始终',
      modeAlwaysDesc: 'DSH 运行期间一直保持唤醒，包括空闲时。',
      keepDisplayLabel: '同时保持显示器常亮',
      keepDisplayHelp: '关闭后只阻止系统休眠，显示器仍可按设定时间关闭。',
      saveFailed: '保存失败，配置没有改变。请重试。',
      limits: '系统策略强制锁屏（如域策略的"计算机不活动限制"）时无法阻止；配置文件修改立即生效，无需重启 DSH。',
    }

    const en = {
      summary: 'Keeps this computer awake while agents work',
      loading: 'Reading configuration…',
      unavailable: 'This Host does not expose the configuration.',
      modeLabel: 'Keep awake',
      modeHint: 'Choose how this computer stays awake while DSH runs.',
      modeOff: 'Off',
      modeOffDesc: 'No awake request; the power plan applies as usual.',
      modeWorking: 'While working',
      modeWorkingDesc: 'Prevents sleep, display power-off, and lock while a turn runs; released when idle.',
      modeAlways: 'Always',
      modeAlwaysDesc: 'Stays awake for as long as DSH runs, including idle time.',
      keepDisplayLabel: 'Keep the display on too',
      keepDisplayHelp: 'When off, only idle sleep is blocked and the display may still power off on schedule.',
      saveFailed: 'Saving failed and the configuration did not change. Try again.',
      limits: 'A forced lock from system policy (for example a domain "machine inactivity limit") cannot be prevented. Configuration changes apply immediately without restarting DSH.',
    }

    const css = [
      ".dska{display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}",
      ".dska-card{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:0.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:10px;background:var(--dsw-alias-settings-card-fill,transparent)}",
      ".dska-head{display:flex;flex-direction:column;gap:2px}",
      ".dska-label{font-weight:500}",
      ".dska-hint{color:var(--dsw-alias-label-tertiary)}",
      ".dska-options{display:flex;flex-direction:column;gap:6px}",
      ".dska-option{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer}",
      ".dska-option:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".dska-option-active{border-color:var(--dsw-alias-state-business-primary)}",
      ".dska-option input{margin:3px 0 0}",
      ".dska-option-body{display:flex;flex-direction:column;gap:1px;min-width:0}",
      ".dska-option-title{font-weight:500}",
      ".dska-option-desc{color:var(--dsw-alias-label-tertiary)}",
      ".dska-toggle{display:flex;align-items:center;gap:8px;cursor:pointer}",
      ".dska-note{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px}",
      ".dska-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px}",
      ".dska-summary{color:inherit}",
    ].join('\n')

    const MODE_OPTIONS = [
      { id: 'off', title: 'modeOff', desc: 'modeOffDesc' },
      { id: 'working', title: 'modeWorking', desc: 'modeWorkingDesc' },
      { id: 'always', title: 'modeAlways', desc: 'modeAlwaysDesc' },
    ]

    /**
     * Render one option row of the mode radio group.
     * @param props - option definition, current mode, and edit callbacks.
     * @returns the labelled radio row.
     */
    function ModeOption(props) {
      const { option, mode, t, disabled, onChange } = props
      const active = mode === option.id
      return h('label', { className: active ? 'dska-option dska-option-active' : 'dska-option' },
        h('input', {
          type: 'radio',
          name: 'dska-mode',
          value: option.id,
          checked: active,
          disabled,
          onChange: () => { onChange(option.id) },
        }),
        h('span', { className: 'dska-option-body' },
          h('span', { className: 'dska-option-title' }, t(option.title)),
          h('span', { className: 'dska-option-desc' }, t(option.desc))))
    }

    /**
     * Render the configuration page for the row.
     * @param props - locale translator, view kind, and the page's form handle.
     * @returns the settings card, or null when the page has nothing to show.
     */
    function KeepAwakePage(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const view = props.view
      const form = props.form
      const subscribe = React.useCallback(
        listener => (form === undefined ? () => {} : form.subscribe(listener)),
        [form],
      )
      const read = React.useCallback(
        () => (form === undefined ? { status: 'unavailable' } : form.getSnapshot()),
        [form],
      )
      const snapshot = React.useSyncExternalStore(subscribe, read, read)
      const [pending, setPending] = React.useState(false)
      const [failed, setFailed] = React.useState(false)

      if (view === 'summary') return h('span', { className: 'dska-summary' }, t('summary'))
      if (form === undefined) return null
      if (snapshot.status === 'loading') return h('p', { className: 'dska-note' }, t('loading'))
      if (snapshot.status === 'unavailable') return h('p', { className: 'dska-note' }, t('unavailable'))

      const value = snapshot.value ?? {}
      const mode = typeof value.mode === 'string' ? value.mode : 'working'
      const keepDisplay = value.keepDisplay !== false
      const disabled = snapshot.writable === false || pending

      const write = (patch) => {
        setPending(true)
        setFailed(false)
        const ops = Object.keys(patch).map(key => ({ op: 'set', path: [key], value: patch[key] }))
        Promise.resolve(form.mutate(ops, snapshot.revision))
          .then(accepted => { if (accepted === false) setFailed(true) })
          .catch(() => { setFailed(true) })
          .then(() => { setPending(false) })
      }

      return h('div', { className: 'dska' },
        h('style', null, css),
        h('div', { className: 'dska-card' },
          h('div', { className: 'dska-head' },
            h('span', { className: 'dska-label' }, t('modeLabel')),
            h('span', { className: 'dska-hint' }, t('modeHint'))),
          h('div', { className: 'dska-options', role: 'radiogroup', 'aria-label': t('modeLabel') },
            MODE_OPTIONS.map(option => h(ModeOption, {
              key: option.id,
              option,
              mode,
              t,
              disabled,
              onChange: next => { write({ mode: next }) },
            }))),
          h('label', { className: 'dska-toggle' },
            h('input', {
              type: 'checkbox',
              checked: keepDisplay,
              disabled,
              onChange: event => { write({ keepDisplay: event.target.checked }) },
            }),
            h('span', null, t('keepDisplayLabel'))),
          h('p', { className: 'dska-note' }, t('keepDisplayHelp')),
          failed ? h('p', { className: 'dska-error', role: 'alert' }, t('saveFailed')) : null),
        h('p', { className: 'dska-note' }, t('limits')))
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-keep-awake: dictionaries')
        ctx.effect(() => ctx.configForms.whileServed([ENTRY], () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: `${ENTRY}#${ROW_ID}`,
          locale: NS,
        }, KeepAwakePage))), 'dsh-keep-awake: configuration page')
      },
    }
  },
})
