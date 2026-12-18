"use client"

import { useMemo, useState } from "react"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Search, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { useCan, useWorkspace } from "@/lib/firebase/workspace-context"
import { removeCampaignFromWorkspace } from "@/lib/integrations/meta"
import { PlatformMark } from "@/components/shared/platform-badge"
import { CAMPAIGN_OBJECTIVE_LABELS } from "@/lib/constants"
import { campaignObjective } from "@/lib/leads"
import { formatCurrency, formatNumber } from "@/lib/format"
import { CAMPAIGN_STATUS_LABELS, PLATFORM_LABELS } from "@/lib/constants"
import { t } from "@/lib/i18n"
import type { CampaignStatus } from "@/types"
import type { MergedCampaign } from "@/lib/campaigns/merged"

const STATUS_VARIANT: Record<CampaignStatus, "default" | "secondary" | "outline"> = {
  active: "default",
  learning: "secondary",
  paused: "secondary",
  ended: "outline",
}

/**
 * `null` means "we cannot measure this yet", and it is shown as such. Zero is
 * reserved for a real measurement of zero, so nobody reads an unconverted
 * campaign as one that performed badly.
 */
function orNoData(value: number | null, render: (v: number) => string): string {
  return value === null ? t.overview.noData : render(value)
}

export function CampaignsTable({ campaigns }: { campaigns: MergedCampaign[] }) {
  const [query, setQuery] = useState("")
  // Server-side `canManageCampaignLinks` is the authority; this only hides
  // the control from roles that would be refused anyway.
  const { canManageCampaignLinks } = useCan()
  const { workspaceId } = useWorkspace()
  const canRemove = canManageCampaignLinks && Boolean(workspaceId)
  const [pending, setPending] = useState<MergedCampaign | null>(null)
  const [busy, setBusy] = useState(false)
  const r = t.campaigns.remove

  async function confirmRemove() {
    if (!pending?.externalId || !workspaceId) return
    setBusy(true)
    try {
      // Only this workspace's link and mirror; nothing is sent to Meta. The
      // realtime listener drops the row by itself once the mirror is gone.
      await removeCampaignFromWorkspace({
        metaCampaignId: pending.externalId,
        workspaceId,
        localCampaignId: pending.id,
      })
      toast.success(r.success, { description: r.successDescription(pending.name) })
      setPending(null)
    } catch (err) {
      toast.error(r.error, { description: err instanceof Error ? err.message : undefined })
    } finally {
      setBusy(false)
    }
  }

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return campaigns
    return campaigns.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        PLATFORM_LABELS[c.platform].toLowerCase().includes(q),
    )
  }, [query, campaigns])

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 p-4">
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.campaigns.searchPlaceholder}
            className="pl-9"
          />
        </div>

        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t.campaigns.table.campaign}</TableHead>
                <TableHead className="hidden sm:table-cell">{t.campaigns.table.objective}</TableHead>
                <TableHead>{t.campaigns.table.status}</TableHead>
                <TableHead className="text-right">{t.campaigns.table.spend}</TableHead>
                <TableHead className="text-right">{t.campaigns.table.leads}</TableHead>
                <TableHead className="text-right">{t.campaigns.table.cpl}</TableHead>
                <TableHead className="text-right">{t.campaigns.table.revenue}</TableHead>
                <TableHead className="text-right">{t.campaigns.table.roas}</TableHead>
                {canRemove && (
                  <TableHead className="w-12 text-right">
                    <span className="sr-only">{t.campaigns.table.actions}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => {
                return (
                  <TableRow key={c.id}>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <PlatformMark platform={c.platform} />
                        <div className="flex flex-col">
                          <span className="font-medium leading-tight">{c.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {PLATFORM_LABELS[c.platform]}
                          </span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <Badge variant="outline">{CAMPAIGN_OBJECTIVE_LABELS[campaignObjective(c)]}</Badge>
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[c.status]}>
                        {CAMPAIGN_STATUS_LABELS[c.status]}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right font-mono text-sm tabular-nums">
                      {orNoData(c.spend, (v) => formatCurrency(v, true))}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {formatNumber(c.leads)}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {orNoData(c.cpl, (v) => formatCurrency(v))}
                    </TableCell>
                    <TableCell className="text-right font-mono text-sm tabular-nums">
                      {orNoData(c.revenue, (v) => formatCurrency(v, true))}
                    </TableCell>
                    <TableCell className="text-right">
                      {c.roas === null ? (
                        <span className="font-mono text-sm text-muted-foreground">{t.overview.noData}</span>
                      ) : (
                        <span
                          className="font-mono text-sm font-semibold tabular-nums"
                          style={{
                            color: c.roas >= 3 ? "var(--success)" : c.roas >= 2 ? "var(--warning)" : "var(--destructive)",
                          }}
                        >
                          {c.roas.toFixed(1)}x
                        </span>
                      )}
                    </TableCell>
                    {canRemove && (
                      <TableCell className="text-right">
                        {c.externalId && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`${r.button}: ${c.name}`}
                            title={r.button}
                            onClick={() => setPending(c)}
                          >
                            <Trash2 className="size-4 text-muted-foreground" />
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        title={r.title}
        description={pending ? r.description(pending.name) : ""}
        actionLabel={r.confirm}
        destructive
        busy={busy}
        onConfirm={confirmRemove}
      />
    </Card>
  )
}
