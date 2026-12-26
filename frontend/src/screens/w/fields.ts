/** The live columns W offers, each read from a quote. */
import type { components } from '@/api/schema'
import type { Value } from './formula'

type Quote = components['schemas']['Quote']

export interface Field {
  header: string
  description: string
  look: 'price' | 'signed' | 'signed-percent' | 'volume' | 'text' | 'time'
  width: number
  /** The value formulas see. Percentages are fractions there, as in Excel: 5% is 0.05. */
  get(q: Quote): Value
}

const price = (header: string, description: string, get: Field['get']): Field => ({
  header,
  description,
  look: 'price',
  width: 100,
  get,
})

const percent = (
  header: string,
  description: string,
  get: (q: Quote) => number | null | undefined,
): Field => ({
  header,
  description,
  look: 'signed-percent',
  width: 90,
  get: (q) => {
    const v = get(q)
    return v === null || v === undefined ? null : v / 100
  },
})

const text = (header: string, description: string, width: number, get: Field['get']): Field => ({
  header,
  description,
  look: 'text',
  width,
  get,
})

export const FIELDS = {
  name: text('Name', 'Name', 200, (q) => q.title),
  last: price('Last', 'Last price', (q) => q.last),
  change: {
    header: 'Chg',
    description: 'Change on the day',
    look: 'signed',
    width: 90,
    get: (q) => q.change,
  },
  change_pct: percent('% Chg', 'Change on the day, %', (q) => q.change_pct),
  volume: {
    header: 'Volume',
    description: 'Volume',
    look: 'volume',
    width: 90,
    get: (q) => q.volume,
  },
  open: price('Open', "Day's open", (q) => q.open ?? null),
  high: price('High', "Day's high", (q) => q.high ?? null),
  low: price('Low', "Day's low", (q) => q.low ?? null),
  high_52w: price('52W High', '52-week high', (q) => q.high_52w ?? null),
  low_52w: price('52W Low', '52-week low', (q) => q.low_52w ?? null),
  change_1m_pct: percent('% 1M', 'Change over a month, %', (q) => q.change_1m_pct),
  change_ytd_pct: percent('% YTD', 'Change this year, %', (q) => q.change_ytd_pct),
  change_1y_pct: percent('% 1Y', 'Change over a year, %', (q) => q.change_1y_pct),
  currency: text('Crncy', 'Currency', 75, (q) => q.currency),
  date: text('Date', 'Date of the last value', 100, (q) => q.date),
  as_of: {
    header: 'Fetched',
    description: 'When the value was last fetched',
    look: 'time',
    width: 85,
    get: (q) => q.as_of,
  },
  source: text('Source', 'Data source', 130, (q) => q.sources.join(', ')),
} satisfies Record<string, Field>

export type FieldKey = keyof typeof FIELDS
export const FIELD_KEYS = Object.keys(FIELDS) as FieldKey[]
