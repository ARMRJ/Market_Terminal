import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudHail,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudRainWind,
  CloudSnow,
  CloudSun,
  Haze,
  type LucideIcon,
  Moon,
  Sun,
  Tornado,
  Wind,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { type ConditionKind, conditionKind } from './weather'

const ICONS: Record<ConditionKind, [icon: LucideIcon, colour: string]> = {
  clear: [Sun, 'text-series-2'],
  partly: [CloudSun, 'text-series-2'],
  cloudy: [Cloud, 'text-fg-muted'],
  fog: [CloudFog, 'text-fg-muted'],
  haze: [Haze, 'text-fg-muted'],
  wind: [Wind, 'text-fg-muted'],
  drizzle: [CloudDrizzle, 'text-series-1'],
  rain: [CloudRain, 'text-series-1'],
  'heavy-rain': [CloudRainWind, 'text-series-1'],
  snow: [CloudSnow, 'text-fg'],
  ice: [CloudHail, 'text-series-3'],
  thunder: [CloudLightning, 'text-series-2'],
  tornado: [Tornado, 'text-down'],
}

const NIGHT: Partial<typeof ICONS> = {
  clear: [Moon, 'text-fg-muted'],
  partly: [CloudMoon, 'text-fg-muted'],
}

/** Sits before the condition's words, which carry the meaning; blank if we don't know them. */
export function ConditionIcon({ condition, night }: { condition: string | null; night: boolean }) {
  const box = 'mr-1.5 inline-block size-3.5 align-[-3px]'
  const kind = conditionKind(condition)
  if (!kind) return <span className={box} />
  const [Icon, colour] = (night && NIGHT[kind]) || ICONS[kind]
  return <Icon aria-hidden data-condition={kind} className={cn(box, colour)} />
}
