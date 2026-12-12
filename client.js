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
      activeHoursLabel: '保持时段（24 小时制）',
      activeHoursHelp: '留空表示全天；例如 08:00-23:00，跨午夜写 22:00-06:00。格式不对时按全天处理并记一条警告。',
      activeHoursPlaceholder: '例如 08:00-23:00',
      acOnlyLabel: '只在接电源时保持',
      acOnlyHelp: '检测到正在用电池时不持有，适合笔记本外出时省电。电源状态读不到时按交流电处理。',
      batteryFloorLabel: '电量下限（%）',
      batteryFloorHelp: '电量降到这个值或更低时不再保持；填 0 关闭这条规则。电源状态最多每 60 秒采样一次，且只在需要保持时采样。',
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
      activeHoursLabel: 'Active hours (24-hour clock)',
      activeHoursHelp: 'Leave empty for all day, for example 08:00-23:00, or 22:00-06:00 across midnight. An unreadable value is treated as all day and logged once.',
      activeHoursPlaceholder: 'for example 08:00-23:00',
      acOnlyLabel: 'Only hold while on AC power',
      acOnlyHelp: 'Do not hold while the machine runs on battery, which is useful on a laptop away from a socket. An unreadable power state is treated as AC.',
      batteryFloorLabel: 'Battery floor (%)',
      batteryFloorHelp: 'Stop holding at or below this charge; 0 disables the rule. The power state is sampled at most every 60 seconds, and only while a hold is wanted.',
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
      ".dska-field{display:flex;flex-direction:column;gap:5px}",
      ".dska-field-label{font-weight:500}",
      ".dska-input{width:100%;box-sizing:border-box;padding:6px 9px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:inherit;font:inherit}",
      ".dska-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}",
      ".dska-input:disabled{opacity:.55;cursor:not-allowed}",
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
     * Render a text setting that commits on blur or Enter, so typing a value
     * does not write the configuration once per keystroke.
     * @param props - label, help, current value, and the commit callback.
     * @returns the labelled input.
     */
    function TextField(props) {
      const { label, help, placeholder, value, disabled, onCommit } = props
      const [draft, setDraft] = React.useState(value)
      React.useEffect(() => { setDraft(value) }, [value])
      const commit = () => {
        if (draft !== value) onCommit(draft)
      }
      return h('label', { className: 'dska-field' },
        h('span', { className: 'dska-field-label' }, label),
        h('input', {
          className: 'dska-input',
          type: 'text',
          value: draft,
          placeholder,
          disabled,
          onChange: event => { setDraft(event.target.value) },
          onBlur: commit,
          onKeyDown: (event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commit()
            }
          },
        }),
        h('span', { className: 'dska-hint' }, help))
    }

    /**
     * Render a bounded integer setting committed on blur or Enter.
     * @param props - label, help, current value, bounds, and the commit callback.
     * @returns the labelled number input.
     */
    function NumberField(props) {
      const { label, help, value, min, max, disabled, onCommit } = props
      const asText = Number.isFinite(Number(value)) ? String(value) : ''
      const [draft, setDraft] = React.useState(asText)
      React.useEffect(() => { setDraft(asText) }, [asText])
      const commit = () => {
        const number = Number(draft)
        if (!Number.isFinite(number)) {
          setDraft(asText)
          return
        }
        const clamped = Math.min(max, Math.max(min, Math.round(number)))
        setDraft(String(clamped))
        if (clamped !== Number(value)) onCommit(clamped)
      }
      return h('label', { className: 'dska-field' },
        h('span', { className: 'dska-field-label' }, label),
        h('input', {
          className: 'dska-input',
          type: 'number',
          min,
          max,
          value: draft,
          disabled,
          onChange: event => { setDraft(event.target.value) },
          onBlur: commit,
          onKeyDown: (event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commit()
            }
          },
        }),
        h('span', { className: 'dska-hint' }, help))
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
      const activeHours = typeof value.activeHours === 'string' ? value.activeHours : ''
      const acOnly = value.acOnly === true
      const batteryFloor = Number.isFinite(Number(value.batteryFloorPercent)) ? Number(value.batteryFloorPercent) : 20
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
        h('div', { className: 'dska-card' },
          h(TextField, {
            label: t('activeHoursLabel'),
            help: t('activeHoursHelp'),
            placeholder: t('activeHoursPlaceholder'),
            value: activeHours,
            disabled,
            onCommit: next => { write({ activeHours: next }) },
          }),
          h('label', { className: 'dska-toggle' },
            h('input', {
              type: 'checkbox',
              checked: acOnly,
              disabled,
              onChange: event => { write({ acOnly: event.target.checked }) },
            }),
            h('span', null, t('acOnlyLabel'))),
          h('p', { className: 'dska-note' }, t('acOnlyHelp')),
          h(NumberField, {
            label: t('batteryFloorLabel'),
            help: t('batteryFloorHelp'),
            value: batteryFloor,
            min: 0,
            max: 100,
            disabled,
            onCommit: next => { write({ batteryFloorPercent: next }) },
          })),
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
