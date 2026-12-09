import { cn } from '@/lib/utils'
import {
  LEAD_SCORING_ENABLED,
  scoreColor,
  scoreDisplay,
  STAGE_LABELS,
  TEMPERATURE_SHORT_LABELS,
  temperatureColor,
  STAGE_TONE,
} from '@/lib/constants'
import type { LeadTemperature, PipelineStage } from '@/types'
import { t } from '@/lib/i18n'

/** Neutral colour for a score that is still pending. */
const PENDING_COLOR = 'var(--muted-foreground)'

/** Circular score gauge used in the lead detail header. */
export function ScoreRing({ score, size = 48 }: { score: number; size?: number }) {
  const color = LEAD_SCORING_ENABLED ? scoreColor(score) : PENDING_COLOR
  const stroke = 4
  const r = (size - stroke) / 2
  const circ = 2 * Math.PI * r
  // While scoring is pending the ring stays empty: no fake fill level.
  const offset = LEAD_SCORING_ENABLED ? circ - (score / 100) * circ : circ
  return (
    <div
      className="relative shrink-0"
      style={{ width: size, height: size }}
      title={LEAD_SCORING_ENABLED ? undefined : t.leads.scorePending}
      aria-label={LEAD_SCORING_ENABLED ? undefined : t.leads.scorePending}
    >
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--muted)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeDasharray={circ}
          strokeDashoffset={offset}
          strokeLinecap="round"
        />
      </svg>
      <span
        className="absolute inset-0 flex items-center justify-center font-mono text-sm font-semibold tabular-nums"
        style={{ color }}
      >
        {scoreDisplay(score)}
      </span>
    </div>
  )
}

/** Small temperature indicator dot, optionally with a text label. */
export function TemperatureDot({
  temperature,
  withLabel = false,
  className,
}: {
  temperature: LeadTemperature
  withLabel?: boolean
  className?: string
}) {
  // The stored temperature is a placeholder while scoring is pending.
  if (!LEAD_SCORING_ENABLED) return null
  const color = temperatureColor(temperature)
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      <span className="size-2 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
      {withLabel && (
        <span className="text-[10px] font-semibold tracking-wide" style={{ color }}>
          {TEMPERATURE_SHORT_LABELS[temperature]}
        </span>
      )}
    </span>
  )
}

export function ScoreBadge({
  score,
  temperature,
  className,
}: {
  score: number
  temperature?: LeadTemperature
  className?: string
}) {
  const color = LEAD_SCORING_ENABLED ? scoreColor(score) : PENDING_COLOR
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <span
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-xs font-semibold tabular-nums"
        style={{ color, backgroundColor: `color-mix(in oklch, ${color} 14%, transparent)` }}
        title={LEAD_SCORING_ENABLED ? undefined : t.leads.scorePending}
        aria-label={LEAD_SCORING_ENABLED ? undefined : t.leads.scorePending}
      >
        {scoreDisplay(score)}
      </span>
      {/* Temperature is a placeholder too while scoring is pending. */}
      {LEAD_SCORING_ENABLED && temperature && (
        <span
          className="text-[10px] font-semibold tracking-wide"
          style={{ color }}
        >
          {TEMPERATURE_SHORT_LABELS[temperature]}
        </span>
      )}
    </span>
  )
}

export function StageBadge({
  stage,
  className,
}: {
  stage: PipelineStage
  className?: string
}) {
  const color = STAGE_TONE[stage]
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium',
        className,
      )}
      style={{ color, backgroundColor: `color-mix(in oklch, ${color} 12%, transparent)` }}
    >
      <span
        className="size-1.5 rounded-full"
        style={{ backgroundColor: color }}
        aria-hidden="true"
      />
      {STAGE_LABELS[stage]}
    </span>
  )
}
