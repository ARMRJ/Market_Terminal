import { registerScreen, type ScreenProps } from '../registry'

const COLUMNS = ['Symbol', 'Last', 'Chg', '% Chg', 'Volume', 'As of', 'Source']

/** Placeholder until phase 4 (watchlists, polling, AG Grid). */
function MonScreen({ args }: ScreenProps) {
  const symbols = args.length > 0 ? args : ['—']
  return (
    <div className="flex h-full flex-col">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-border text-2xs uppercase tracking-wider text-fg-subtle">
            {COLUMNS.map((c) => (
              <th key={c} className="px-3 py-1.5 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {symbols.map((s) => (
            <tr key={s} className="border-b border-border/60">
              <td className="num px-3 py-1.5 text-fg">{s}</td>
              {COLUMNS.slice(1).map((c) => (
                <td key={c} className="num px-3 py-1.5 text-fg-subtle">
                  —
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="m-auto text-fg-subtle">Live watchlist arrives in phase 4.</p>
    </div>
  )
}

registerScreen({
  mnemonic: 'MON',
  title: 'Market monitor',
  description: 'Watchlist of tickers across asset classes',
  component: MonScreen,
})
