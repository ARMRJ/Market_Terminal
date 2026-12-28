import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/api/client'
import { type ImportResult, readText } from './portfolio'

export const portfolioKey = (account: string | null) => ['portfolio', account] as const

/** Positions and P&L for `account` (the first account when null), refreshed every `pollMs`
 * so new prices from the quote scheduler show up. */
export function usePortfolio(account: string | null, pollMs: number) {
  return useQuery({
    queryKey: portfolioKey(account),
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/portfolio', {
        params: { query: account ? { account } : {} },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load the portfolio'))
      return data
    },
    refetchInterval: pollMs,
    placeholderData: keepPreviousData,
  })
}

export function useTransactions(account: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['portfolio-transactions', account],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/portfolio/transactions', {
        params: { query: account ? { account } : {} },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load transactions'))
      return data
    },
    enabled,
  })
}

function useRefreshAfter() {
  const client = useQueryClient()
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['portfolio'] }),
      client.invalidateQueries({ queryKey: ['portfolio-transactions'] }),
    ])
}

/** Upload picked files (transactions first, so the holdings snapshot is checked against
 * the full history), or import everything in the server's import folder. */
export function useImport() {
  const refresh = useRefreshAfter()
  return useMutation({
    mutationFn: async (files: File[] | 'folder'): Promise<ImportResult[]> => {
      if (files === 'folder') {
        const { data, error } = await api.POST('/api/portfolio/import-folder')
        if (error || !data) throw new Error(errorMessage(error, 'Import failed'))
        return data
      }
      const ordered = [...files].sort(
        (a, b) =>
          Number(a.name.startsWith('account_details')) -
            Number(b.name.startsWith('account_details')) || a.name.localeCompare(b.name),
      )
      const results: ImportResult[] = []
      for (const file of ordered) {
        const { data, error } = await api.POST('/api/portfolio/import', {
          body: { name: file.name, content: await readText(file) },
        })
        if (error || !data) throw new Error(errorMessage(error, `Import of ${file.name} failed`))
        results.push(data)
      }
      return results
    },
    onSettled: refresh,
  })
}

export function useSetQuoteSymbol() {
  const refresh = useRefreshAfter()
  return useMutation({
    mutationFn: async (v: { symbol: string; quote_symbol: string; price_currency: string }) => {
      const { error } = await api.PUT('/api/portfolio/symbols/{symbol}', {
        params: { path: { symbol: v.symbol } },
        body: { quote_symbol: v.quote_symbol, price_currency: v.price_currency },
      })
      if (error) throw new Error(errorMessage(error, 'Could not save the ticker'))
    },
    // Not waited for: recalculating takes a moment, and a failure must show before that.
    onSettled: () => {
      void refresh()
    },
  })
}

export function useUpdateAccount() {
  const refresh = useRefreshAfter()
  return useMutation({
    mutationFn: async (v: { account: string; name: string; type: string }) => {
      const { error } = await api.PUT('/api/portfolio/accounts/{account}', {
        params: { path: { account: v.account } },
        body: { name: v.name, type: v.type },
      })
      if (error) throw new Error(errorMessage(error, 'Could not save the account'))
    },
    // Not waited for: recalculating takes a moment, and a failure must show before that.
    onSettled: () => {
      void refresh()
    },
  })
}

export function useDismissSkipped() {
  const refresh = useRefreshAfter()
  return useMutation({
    mutationFn: async (account: string) => {
      const { error } = await api.POST('/api/portfolio/accounts/{account}/dismiss-skipped', {
        params: { path: { account } },
      })
      if (error) throw new Error(errorMessage(error, 'Could not dismiss them'))
    },
    onSuccess: refresh,
  })
}
