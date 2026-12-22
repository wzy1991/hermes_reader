/**
 * 排版面板：阅读方式（滚动/翻页）、字号、行距、页边距、字体、单/双栏（翻页时）、主题。每本书独立保存。
 */
import { FONT_STACKS, LIMITS, THEME_COLORS, type FontFamily, type LayoutPrefs, type ReadMode, type ReaderTheme } from '../layoutPrefs'
import { useInterfacePrefs } from '../interfacePrefs'

interface Props {
  prefs: LayoutPrefs
  onChange: (fn: (p: LayoutPrefs) => LayoutPrefs) => void
  onReset: () => void
}

function Slider({ label, value, min, max, step, unit, onChange }: { label: string; value: number; min: number; max: number; step: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="grid grid-cols-[56px_1fr_52px] items-center gap-3">
      <span className="text-ink-2">{label}</span>
      <input type="range" aria-label={label} aria-valuetext={`${value}${unit}`} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-5 w-full min-w-0 cursor-pointer accent-accent" />
      <span className="text-right font-mono text-xs tabular-nums">{value}{unit}</span>
    </label>
  )
}

function Seg<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { v: T; t: string; style?: React.CSSProperties }[]; onChange: (v: T) => void }) {
  return (
    <div className="grid grid-cols-[56px_1fr] items-center gap-3">
      <span className="text-ink-2">{label}</span>
      <div className="flex gap-1 rounded-lg border border-line p-1">
        {options.map((o) => (
          <button
            key={String(o.v)}
            onClick={() => onChange(o.v)}
            aria-pressed={value === o.v}
            style={o.style}
            className={`flex-1 rounded-md py-1.5 text-sm transition ${value === o.v ? 'btn-primary font-medium' : 'hover:bg-muted'}`}
          >
            {o.t}
          </button>
        ))}
      </div>
    </div>
  )
}

export default function LayoutPanel({ prefs, onChange, onReset }: Props) {
  const [ui, setUi] = useInterfacePrefs()
  const set = <K extends keyof LayoutPrefs>(k: K) => (v: LayoutPrefs[K]) => onChange((p) => ({ ...p, [k]: v }))
  return (
    <div className="glass max-h-[calc(100dvh-64px)] w-[352px] max-w-[calc(100vw-24px)] space-y-4 overflow-y-auto bg-surface p-5 text-sm">
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-medium text-ink">排版 <span className="font-normal text-ink-3">· 仅对本书生效</span></span>
        <button onClick={onReset} className="text-xs text-ink-3 hover:text-accent">恢复默认</button>
      </div>
      <Seg<ReadMode> label="阅读" value={prefs.readMode} onChange={set('readMode')} options={[{ v: 'scroll', t: '滚动' }, { v: 'paged', t: '翻页' }]} />
      <div className="grid grid-cols-3 gap-2" role="group" aria-label="阅读主题">
        {([['day', '日间'], ['sepia', '护眼'], ['night', '深色']] as const).map(([key, label]) => (
          <button
            key={key}
            onClick={() => set('theme')(key)}
            aria-pressed={prefs.theme === key}
            style={{ background: THEME_COLORS[key].bg, color: THEME_COLORS[key].fg }}
            className="flex items-center justify-center gap-2 rounded-lg border border-line py-2 text-xs hover:border-accent aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
          >
            <span aria-hidden="true" className="font-serif text-lg">阅</span>
            {label}
          </button>
        ))}
      </div>
      <Slider label="字号" value={prefs.fontSize} min={LIMITS.fontSize[0]} max={LIMITS.fontSize[1]} step={1} unit="px" onChange={set('fontSize')} />
      <Slider label="行距" value={prefs.lineHeight} min={LIMITS.lineHeight[0]} max={LIMITS.lineHeight[1]} step={0.1} unit="×" onChange={(v) => set('lineHeight')(Math.round(v * 10) / 10)} />
      {prefs.readMode === 'scroll' && <Slider label="最大行宽" value={prefs.lineWidth} min={LIMITS.lineWidth[0]} max={LIMITS.lineWidth[1]} step={1} unit=" 字" onChange={set('lineWidth')} />}
      <Slider label="页边距" value={prefs.margin} min={LIMITS.margin[0]} max={LIMITS.margin[1]} step={8} unit="px" onChange={set('margin')} />
      <Seg<FontFamily>
        label="字体"
        value={prefs.fontFamily}
        onChange={set('fontFamily')}
        options={[
          { v: 'serif', t: '宋体', style: { fontFamily: FONT_STACKS.serif } },
          { v: 'sans', t: '黑体', style: { fontFamily: FONT_STACKS.sans } },
          { v: 'kai', t: '楷体', style: { fontFamily: FONT_STACKS.kai } },
        ]}
      />
      {prefs.readMode === 'paged' && <Seg<1 | 2> label="分栏" value={prefs.columns} onChange={set('columns')} options={[{ v: 1, t: '单栏' }, { v: 2, t: '双栏' }]} />}
      <div className="space-y-4 border-t border-line pt-4">
        <p className="text-xs text-ink-2">界面 · 对本机所有书籍生效</p>
        <Slider label="界面字号" value={ui.fontSize} min={16} max={22} step={1} unit="px" onChange={(fontSize) => setUi({ fontSize })} />
        <Slider label="侧栏宽度" value={ui.sidebarWidth} min={240} max={520} step={10} unit="px" onChange={(sidebarWidth) => setUi({ sidebarWidth })} />
        <button className="text-xs text-accent hover:underline" onClick={() => setUi({ fontSize: 16, sidebarWidth: 300 })}>恢复界面默认</button>
      </div>
    </div>
  )
}
