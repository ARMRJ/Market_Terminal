import {
  AlertTriangle,
  ArrowUpRight,
  Brush,
  ChartNoAxesGantt,
  Equal,
  type LucideIcon,
  Magnet,
  Minus,
  MoveHorizontal,
  RefreshCw,
  Rows3,
  SeparatorVertical,
  Slash,
  StickyNote,
  Tag,
  Trash2,
} from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import {
  type CandleStyle,
  createTaChart,
  DRAW_TOOLS,
  type Drawing,
  type DrawTool,
  MAIN_INDICATORS,
  SUB_INDICATORS,
  type TaChart,
} from '@/charts/taChart'
import { readChartTheme } from '@/charts/theme'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import { useRefreshSeries, useSeries } from '../g/useSeries'
import { formatNumber, formatSigned } from '../mon/watchlist'
import { usePanelValue } from '../panelState'
import { registerScreen, type ScreenProps } from '../registry'
import { pricePrecision, toCandles } from './candles'

const STYLES: { value: CandleStyle; label: string }[] = [
  { value: 'candles', label: 'Candles' },
  { value: 'hollow', label: 'Hollow' },
  { value: 'ohlc', label: 'OHLC' },
  { value: 'line', label: 'Line' },
]

const TOOL_ICONS: Record<DrawTool, LucideIcon> = {
  trend: Slash,
  ray: ArrowUpRight,
  extended: MoveHorizontal,
  hline: Minus,
  price: Tag,
  vline: SeparatorVertical,
  parallel: Equal,
  channel: Rows3,
  fib: ChartNoAxesGantt,
  note: StickyNote,
  brush: Brush,
}

function ToolButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string
  active?: boolean
  onClick(): void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'grid size-7 place-items-center rounded-sm text-fg-muted hover:bg-surface-3 hover:text-fg',
        active && 'bg-accent-muted text-accent',
      )}
    >
      {children}
    </button>
  )
}

function Toggles({
  label,
  names,
  on,
  setOn,
  disabled = [],
}: {
  label: string
  names: readonly string[]
  on: string[]
  setOn(next: string[]): void
  disabled?: readonly string[]
}) {
  return (
    <fieldset aria-label={label} className="flex items-center gap-0.5">
      <span className="mr-1 text-2xs uppercase tracking-wider text-fg-subtle">{label}</span>
      {names.map((n) => (
        <button
          key={n}
          type="button"
          disabled={disabled.includes(n)}
          aria-pressed={on.includes(n)}
          onClick={() => setOn(on.includes(n) ? on.filter((x) => x !== n) : [...on, n])}
          className={cn(
            'num rounded-sm px-1.5 py-0.5 text-2xs text-fg-muted hover:text-fg disabled:opacity-40',
            on.includes(n) && 'bg-surface-3 text-fg',
          )}
        >
          {n}
        </button>
      ))}
    </fieldset>
  )
}

/** Asks for a note's text, then starts placing it on the chart. */
function NoteInput({ onDone }: { onDone(text: string | null): void }) {
  const [text, setText] = useState('')
  return (
    <form
      className="absolute left-10 top-2 z-10 flex gap-1 rounded-sm border border-border-strong bg-surface-2 p-1 shadow-lg shadow-black/30"
      onSubmit={(e) => {
        e.preventDefault()
        onDone(text.trim() || null)
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: opened on purpose by the note tool
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation() // typing here must not open the command bar
          if (e.key === 'Escape') onDone(null)
        }}
        onBlur={() => onDone(null)}
        placeholder="Note text, then click the chart"
        aria-label="Note text"
        className="h-6 w-56 bg-transparent px-1 text-2xs text-fg outline-none placeholder:text-fg-subtle"
      />
    </form>
  )
}

function Message({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'error' }) {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-0 grid place-items-center p-6 text-center',
        tone === 'error' ? 'text-down' : 'text-fg-subtle',
      )}
    >
      <div className="max-w-md">{children}</div>
    </div>
  )
}

function GpScreen(props: ScreenProps) {
  const { args } = props
  const symbol = args[0] ?? ''
  const derived = /[/~]/.test(symbol)
  const [query] = useSeries(symbol && !derived ? [symbol] : [])
  const refresh = useRefreshSeries()
  const data = query?.data
  const isBars = data?.series.kind === 'bars'

  // Saved with the panel. Indicator names we no longer offer are dropped.
  const [savedStyle, setStyle] = usePanelValue<CandleStyle>(props, 'style', 'candles')
  const style = STYLES.some((s) => s.value === savedStyle) ? savedStyle : 'candles'
  const [savedMain, setMain] = usePanelValue<string[]>(props, 'main', ['MA'])
  const main = savedMain.filter((n) => (MAIN_INDICATORS as readonly string[]).includes(n))
  const [savedSub, setSub] = usePanelValue<string[]>(props, 'sub', ['VOL'])
  const sub = savedSub.filter((n) => (SUB_INDICATORS as readonly string[]).includes(n))
  const [magnet, setMagnet] = usePanelValue(props, 'magnet', false)
  /** Drawings per instrument (by series id), so switching back brings them back. */
  const [drawings, setDrawings] = usePanelValue<Record<string, Drawing[]>>(props, 'drawings', {})
  const drawingsRef = useRef(drawings)
  drawingsRef.current = drawings
  const [noteOpen, setNoteOpen] = useState(false)

  const container = useRef<HTMLDivElement>(null)
  const chart = useRef<TaChart | null>(null)
  const theme = useMemo(() => readChartTheme(), [])

  useEffect(() => {
    if (!container.current) return
    chart.current = createTaChart(container.current, theme)
    return () => {
      chart.current?.destroy()
      chart.current = null
    }
  }, [theme])

  const candles = useMemo(() => (data ? toCandles(data) : []), [data])
  useEffect(() => {
    if (!data || candles.length === 0) return
    const id = data.series.id
    chart.current?.setData(
      candles,
      { ticker: id, pricePrecision: pricePrecision(candles), volumePrecision: 0 },
      drawingsRef.current[id] ?? [],
    )
  }, [data, candles])

  const seriesId = data?.series.id
  useEffect(() => {
    chart.current?.onDrawingsChange((list) => {
      if (!seriesId) return
      const { [seriesId]: _old, ...others } = drawingsRef.current
      setDrawings(list.length > 0 ? { ...others, [seriesId]: list } : others)
    })
  })

  // Value series have no OHLC or volume: line only, no volume pane.
  const effectiveStyle = isBars || !data ? style : 'line'
  useEffect(() => chart.current?.setStyle(effectiveStyle), [effectiveStyle])
  const effectiveSub = useMemo(
    () => (isBars || !data ? sub : sub.filter((n) => n !== 'VOL' && n !== 'OBV')),
    [isBars, data, sub],
  )
  useEffect(() => chart.current?.setIndicators(main, effectiveSub), [main, effectiveSub])
  useEffect(() => chart.current?.setMagnet(magnet), [magnet])

  const last = candles.at(-1)
  const prev = candles.at(-2)
  const decimals = pricePrecision(candles)
  const change = last && prev ? last.close - prev.close : null
  const failed = data?.series.last_ingest?.status === 'error'

  const draw = (tool: DrawTool) => {
    if (tool === 'note') setNoteOpen(true)
    else chart.current?.draw(tool)
  }

  if (!symbol) {
    return (
      <Message>
        Type one instrument then <span className="num text-fg">GP</span>, e.g.{' '}
        <span className="num text-fg">AAPL GP</span> or{' '}
        <span className="num text-fg">BTC-USD GP</span>
      </Message>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-3 py-1">
        <Segmented<CandleStyle>
          label="Chart style"
          options={STYLES.map((s) => ({ ...s, disabled: !isBars && s.value !== 'line' && !!data }))}
          value={effectiveStyle}
          onChange={setStyle}
        />
        <Toggles label="Overlay" names={MAIN_INDICATORS} on={main} setOn={setMain} />
        <Toggles
          label="Pane"
          names={SUB_INDICATORS}
          on={effectiveSub}
          setOn={setSub}
          disabled={isBars || !data ? [] : ['VOL', 'OBV']}
        />
      </div>
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1.5">
        {data && (
          <>
            <span className="text-fg">{data.series.title}</span>
            <span className="num text-2xs text-fg-subtle">{data.series.id}</span>
            {last && (
              <span className="num text-fg">
                {formatNumber(last.close, decimals)}
                {data.series.currency && (
                  <span className="text-2xs text-fg-subtle"> {data.series.currency}</span>
                )}
              </span>
            )}
            {change !== null && prev && (
              <span className={cn('num text-2xs', change >= 0 ? 'text-up' : 'text-down')}>
                {formatSigned(change, decimals)} (
                {formatSigned((change / prev.close) * 100, 2, '%')})
              </span>
            )}
            <span className="num truncate text-2xs text-fg-subtle">
              {data.series.last_date ? `to ${data.series.last_date}` : 'no data yet'}
              {data.series.sources.length > 0 && ` · ${data.series.sources.join(', ')}`}
              {!isBars && ' · one value per date, drawn as a line'}
            </span>
            {failed && (
              <span
                className="flex items-center gap-1 text-2xs text-down"
                title={data.series.last_ingest?.error ?? undefined}
              >
                <AlertTriangle size={12} /> last fetch failed
              </span>
            )}
            <button
              type="button"
              aria-label={`Refresh ${data.series.title}`}
              title="Fetch from the provider now"
              onClick={() => refresh.mutate(data.series.id)}
              disabled={refresh.isPending}
              className="grid size-5 place-items-center rounded-sm text-fg-subtle hover:bg-surface-3 hover:text-fg disabled:opacity-50"
            >
              <RefreshCw size={12} className={cn(refresh.isPending && 'animate-spin')} />
            </button>
          </>
        )}
        {args.length > 1 && (
          <span className="text-2xs text-fg-subtle">
            GP shows one instrument; use G to compare {args.join(' ')}.
          </span>
        )}
        <span className="ml-auto text-2xs text-fg-subtle">Right-click a drawing to delete it</span>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Drawing tools"
          className="flex shrink-0 flex-col items-center gap-0.5 border-r border-border p-1"
        >
          {(Object.keys(DRAW_TOOLS) as DrawTool[]).map((tool) => {
            const Icon = TOOL_ICONS[tool]
            return (
              <ToolButton key={tool} title={DRAW_TOOLS[tool].label} onClick={() => draw(tool)}>
                <Icon size={14} />
              </ToolButton>
            )
          })}
          <div className="my-1 h-px w-5 bg-border" />
          <ToolButton
            title="Magnet: snap points to open/high/low/close"
            active={magnet}
            onClick={() => setMagnet(!magnet)}
          >
            <Magnet size={14} />
          </ToolButton>
          <ToolButton title="Remove all drawings" onClick={() => chart.current?.clearDrawings()}>
            <Trash2 size={14} />
          </ToolButton>
        </nav>
        <div className="relative min-w-0 flex-1">
          <div ref={container} className="absolute inset-0" />
          {noteOpen && (
            <NoteInput
              onDone={(text) => {
                setNoteOpen(false)
                if (text) chart.current?.draw('note', text)
              }}
            />
          )}
          {derived && (
            <Message>
              GP draws one instrument. Ratios and spreads (
              <span className="num text-fg">{symbol}</span>) are in G.
            </Message>
          )}
          {query?.isPending && (
            <Message>Loading… (a new ticker downloads its full history first)</Message>
          )}
          {query?.error && <Message tone="error">{query.error.message}</Message>}
          {data && candles.length === 0 && (
            <Message>No data stored yet. It is being fetched in the background.</Message>
          )}
        </div>
      </div>
    </div>
  )
}

registerScreen({
  mnemonic: 'GP',
  title: 'Price graph',
  description: 'Candles with indicators and drawing tools for one instrument',
  component: GpScreen,
})
