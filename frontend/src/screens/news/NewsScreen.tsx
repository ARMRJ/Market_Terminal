import type { CellKeyDownEvent, ColDef, RowClickedEvent } from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Segmented } from '@/components/ui/segmented'
import { gridTheme } from '@/grid/theme'
import { cn } from '@/lib/utils'
import { openExternal } from '@/shell/bridge'
import { registerScreen, type ScreenProps } from '../registry'
import {
  argsToQuery,
  feedHealth,
  formatFull,
  formatNewsTime,
  itemTime,
  type NewsItem,
  queryToArgs,
  sourceCounts,
} from './news'
import { useNews } from './useNews'

/** How often NEWS asks our API for headlines. Feeds themselves are fetched by the backend
 * every `MT_NEWS_REFRESH_MINUTES` (10 by default). */
const POLL_OPTIONS = [
  { value: '60000', label: '1m' },
  { value: '300000', label: '5m' },
  { value: '900000', label: '15m' },
] as const
type Poll = (typeof POLL_OPTIONS)[number]['value']

const ALL = ''

const COLUMNS: ColDef<NewsItem>[] = [
  {
    colId: 'time',
    headerName: 'Time',
    valueGetter: (p) => (p.data ? itemTime(p.data) : null),
    valueFormatter: (p) => (p.value ? formatNewsTime(p.value) : ''),
    tooltipValueGetter: (p) =>
      p.data
        ? p.data.published_at
          ? `Published ${formatFull(p.data.published_at)}`
          : `Undated by the feed; first seen ${formatFull(p.data.first_seen_at)}`
        : '',
    sort: 'desc',
    cellClass: 'text-fg-muted',
    width: 82,
  },
  {
    colId: 'source',
    headerName: 'Source',
    field: 'source',
    cellClass: 'font-sans text-fg-muted',
    width: 150,
  },
  {
    colId: 'title',
    headerName: 'Headline',
    field: 'title',
    tooltipValueGetter: (p) => p.data?.summary || p.data?.title,
    cellClass: 'font-sans text-fg cursor-pointer',
    flex: 2,
    minWidth: 260,
  },
  {
    colId: 'summary',
    headerName: 'Summary',
    field: 'summary',
    cellClass: 'font-sans text-fg-subtle cursor-pointer',
    flex: 3,
    minWidth: 200,
  },
]

function SearchBox({ value, onSearch }: { value: string; onSearch(query: string): void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSearch(text)
      }}
    >
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        // Typing here must not open the command bar; Escape clears the search.
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') {
            setText('')
            onSearch('')
          }
        }}
        placeholder="Search headlines, e.g. fed rates"
        aria-label="Search headlines"
        className="h-6 w-56 rounded-sm border border-border bg-surface-2 px-2 text-2xs text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
      />
    </form>
  )
}

function NewsScreen({ args, setArgs }: ScreenProps) {
  const query = argsToQuery(args)
  const [poll, setPoll] = useState<Poll>('60000')
  const [source, setSource] = useState(ALL)
  const { news, refresh } = useNews(query, Number(poll))
  const theme = useMemo(() => gridTheme(), [])

  const items = news.data?.items ?? []
  const health = feedHealth(news.data?.feeds ?? [])
  const sources = useMemo(() => sourceCounts(news.data?.items ?? []), [news.data])
  const rows = useMemo(
    () => (source === ALL ? items : items.filter((i) => i.source === source)),
    [items, source],
  )
  const error = news.error ?? refresh.error

  const onRowClicked = (e: RowClickedEvent<NewsItem>) => {
    if (e.data) openExternal(e.data.link)
  }
  const onCellKeyDown = (e: CellKeyDownEvent<NewsItem>) => {
    const key = (e.event as KeyboardEvent | null | undefined)?.key
    if (!e.data || key !== 'Enter') return // letters still open the command bar
    openExternal(e.data.link)
    e.event?.stopPropagation()
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        <SearchBox value={query} onSearch={(q) => setArgs(queryToArgs(q))} />
        <select
          value={source}
          onChange={(e) => setSource(e.target.value)}
          aria-label="Source"
          className="h-6 max-w-48 rounded-sm border border-border bg-surface-2 px-1.5 text-2xs text-fg outline-none focus:border-accent"
        >
          <option value={ALL}>All sources ({items.length})</option>
          {source !== ALL && !sources.some((s) => s.source === source) && (
            <option value={source}>{source} (0)</option>
          )}
          {sources.map((s) => (
            <option key={s.source} value={s.source}>
              {s.source} ({s.count})
            </option>
          ))}
        </select>
        <Segmented<Poll> label="Refresh" options={POLL_OPTIONS} value={poll} onChange={setPoll} />
        <button
          type="button"
          onClick={() => refresh.mutate()}
          disabled={refresh.isPending}
          title="Fetch every feed now"
          className="flex h-6 items-center gap-1 rounded-sm border border-border px-1.5 text-2xs text-fg-muted hover:text-fg disabled:opacity-60"
        >
          <RefreshCw size={11} className={cn(refresh.isPending && 'animate-spin')} />
          {refresh.isPending ? 'Fetching…' : 'Fetch'}
        </button>
        {error && (
          <span className="flex items-center gap-1 text-2xs text-down">
            <AlertTriangle size={12} /> {error.message}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 text-2xs text-fg-subtle">
          {health.total > 0 && (
            <span className="num">
              {health.total} feeds
              {health.lastOk && ` · updated ${formatNewsTime(health.lastOk)}`}
            </span>
          )}
          {health.failing.length > 0 && (
            <span
              className="flex items-center gap-1 text-down"
              title={health.failing.map((f) => `${f.name}\n  ${f.error}`).join('\n')}
            >
              <AlertTriangle size={11} /> {health.failing.length} failing
            </span>
          )}
        </span>
      </div>
      {news.isPending ? (
        <p className="m-auto text-fg-subtle">Loading…</p>
      ) : health.total === 0 && items.length === 0 ? (
        <p className="m-auto max-w-sm text-center text-fg-subtle">
          No feeds yet. Add RSS or Atom URLs to <span className="num text-fg">rss_urls.txt</span>,
          one per line (optionally followed by a label), then press Fetch.
        </p>
      ) : rows.length === 0 ? (
        <p className="m-auto flex items-center gap-2 text-fg-subtle">
          {health.pending || refresh.isPending ? (
            <>
              <Loader2 size={13} className="animate-spin" /> Fetching feeds…
            </>
          ) : query ? (
            `No headlines match “${query}”`
          ) : (
            'No headlines'
          )}
        </p>
      ) : (
        <div className="min-h-0 flex-1">
          <AgGridReact<NewsItem>
            theme={theme}
            rowData={rows}
            columnDefs={COLUMNS}
            defaultColDef={{ sortable: true, resizable: true }}
            getRowId={(p) => p.data.id}
            onRowClicked={onRowClicked}
            onCellKeyDown={onCellKeyDown}
            tooltipShowDelay={500}
            animateRows={false}
          />
        </div>
      )}
    </div>
  )
}

registerScreen({
  mnemonic: 'NEWS',
  title: 'News',
  description: 'Headlines from your RSS feeds; add words to search, e.g. FED NEWS',
  component: NewsScreen,
})
