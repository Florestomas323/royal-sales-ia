"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertTriangle, Download, ImagePlus, Loader2, Package, Star, Trash2, Upload, Wand2, X,
} from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { cn } from "@/lib/utils"
import { t } from "@/lib/i18n"
import { ASPECTS, type ContentAssetView, type ImageAspect } from "@/lib/content-lab/images/types"
import { DEFAULT_MODEL_ID, MONTHLY_CREDITS, formatCreditPrice, formatCredits } from "@/lib/content-lab/images/catalog"
import {
  ApiError, downloadAsset, fetchAsset, fetchLibrary, patchAsset, removeAsset, startGeneration, topUp,
  uploadReferenceFile, useAssetObjectUrl, validateReferenceFile, type LibraryResponse,
} from "@/lib/content-lab/images/client"

const m = t.modules.contentLab.images

type ErrorKey = keyof typeof m.errors

function errorText(err: unknown): string {
  const code = err instanceof ApiError ? err.code : ""
  return code in m.errors ? m.errors[code as ErrorKey] : m.errors.generic
}

const ASPECT_CLASS: Record<ImageAspect, string> = {
  "1:1": "aspect-square",
  "4:5": "aspect-[4/5]",
  "9:16": "aspect-[9/16]",
  "16:9": "aspect-video",
}

/**
 * Image generation for Content Lab. Everything sensitive happens on the
 * server: credits, limits, the provider key and the private files. This
 * component only renders what the API returns.
 */
export function ImageStudio({ workspaceId, isSuperAdmin }: { workspaceId: string | null; isSuperAdmin: boolean }) {
  const [library, setLibrary] = useState<LibraryResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [prompt, setPrompt] = useState("")
  const [aspect, setAspect] = useState<ImageAspect>("1:1")
  const [modelId, setModelId] = useState(DEFAULT_MODEL_ID)
  const [reference, setReference] = useState<{ id: string; preview: string | null; fromProducts: boolean } | null>(null)
  const [saveReference, setSaveReference] = useState(false)
  const [productLabel, setProductLabel] = useState("")
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [promptError, setPromptError] = useState<string | null>(null)
  const [tab, setTab] = useState("history")
  const fileRef = useRef<HTMLInputElement>(null)
  const productFileRef = useRef<HTMLInputElement>(null)

  const workspaceMissing = isSuperAdmin && !workspaceId

  const reload = useCallback(async () => {
    if (workspaceMissing) {
      setLibrary(null)
      setLoading(false)
      return
    }
    try {
      setLibrary(await fetchLibrary(workspaceId))
    } catch (err) {
      toast.error(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [workspaceId, workspaceMissing])

  useEffect(() => {
    setLoading(true)
    void reload()
  }, [reload])

  // Poll jobs in flight. The server throttles provider checks per job.
  const processingIds = useMemo(
    () => (library?.assets ?? []).filter((a) => a.status === "processing").map((a) => a.id),
    [library],
  )
  useEffect(() => {
    if (processingIds.length === 0) return
    // A poll can take up to ~45 s while the server resends a pending submit;
    // ticks never overlap.
    let inFlight = false
    const timer = setInterval(async () => {
      if (inFlight) return
      inFlight = true
      let changed = false
      for (const id of processingIds) {
        try {
          const { asset } = await fetchAsset(id, workspaceId)
          if (asset.status !== "processing") {
            changed = true
            if (asset.status === "failed" && asset.failureReason) toast.error(m.failures[asset.failureReason])
          }
        } catch {
          /* next tick */
        }
      }
      inFlight = false
      if (changed) void reload()
    }, 5000)
    return () => clearInterval(timer)
  }, [processingIds, workspaceId, reload])

  const assets = library?.assets ?? []
  const history = assets.filter((a) => a.kind === "generated")
  const favorites = history.filter((a) => a.favorite)
  const products = assets.filter((a) => a.kind === "product")
  const expiringSoon = history.filter((a) => !a.favorite && a.status === "ready" && a.daysLeft !== null && a.daysLeft <= 7)
  const model = library?.models.find((x) => x.id === modelId) ?? library?.models[0]
  const credits = library?.credits
  const configured = library?.configured

  async function pickFile(file: File | undefined, asProduct: boolean) {
    if (!file || !workspaceId) return
    const invalid = validateReferenceFile(file)
    if (invalid) {
      toast.error(invalid === "too_large" ? m.tooLarge : m.badType)
      return
    }
    setUploading(true)
    try {
      // The path prefix uses the workspace in view; the server re-derives the
      // real one from the membership and refuses any other prefix.
      const asset = await uploadReferenceFile(file, workspaceId, {
        asProduct,
        label: asProduct ? productLabel.trim() || file.name.replace(/\.[^.]+$/, "").slice(0, 80) : null,
      })
      if (asProduct) {
        toast.success(m.productAdded)
        await reload()
      } else {
        setReference({ id: asset.id, preview: URL.createObjectURL(file), fromProducts: false })
      }
    } catch (err) {
      toast.error(m.uploadError, { description: errorText(err) })
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ""
      if (productFileRef.current) productFileRef.current.value = ""
    }
  }

  function clearReference() {
    if (reference?.preview) URL.revokeObjectURL(reference.preview)
    setReference(null)
    setSaveReference(false)
  }

  async function generate() {
    if (busy) return
    if (prompt.trim().length < 3) {
      setPromptError(m.promptRequired)
      return
    }
    setPromptError(null)
    setBusy(true)
    try {
      const res = await startGeneration({
        workspaceId,
        prompt: prompt.trim(),
        aspect,
        modelId: model?.id ?? DEFAULT_MODEL_ID,
        referenceAssetId: reference?.id ?? null,
        saveReference: Boolean(reference && !reference.fromProducts && saveReference),
        referenceLabel: productLabel.trim(),
      })
      toast.success(m.started)
      if (res.submitPending) toast.info(m.submitPending)
      if (res.referenceSaved === false) toast.warning(m.referenceNotSaved, { description: res.referenceError ? errorText(new ApiError(res.referenceError, 409)) : undefined })
      if (reference && !reference.fromProducts) clearReference()
      setTab("history")
      await reload()
    } catch (err) {
      toast.error(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (workspaceMissing) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{m.title}</CardTitle>
          <CardDescription>{m.workspaceRequired}</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  if (loading && !library) return <Skeleton className="h-96 rounded-xl" />

  const remaining = credits ? credits.availableMicros : 0
  const total = credits ? credits.allowanceMicros + credits.topUpMicros : 0
  const approx = model && model.priceMicros > 0 ? Math.floor(remaining / model.priceMicros) : 0
  const renewDate = credits ? new Date(credits.renewsAt).toLocaleDateString("es", { day: "numeric", month: "long" }) : ""
  const disabled = !configured?.provider || !configured?.storage || busy || uploading
  const usedMb = library ? (library.storage.permanentBytes / (1024 * 1024)).toFixed(0) : "0"

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Wand2 className="size-4" />
            {m.title}
          </CardTitle>
          <CardDescription>{m.description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {credits && (
            <div className="flex flex-col gap-2 rounded-lg border px-3 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="font-medium">{m.credits}</span>
                <span>
                  <strong>{formatCredits(remaining)}</strong> {m.creditsOf} {formatCredits(total)} {m.creditsUnit}
                  {approx > 0 && <span className="text-muted-foreground"> · {m.approxImages.replace("{n}", String(approx))}</span>}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${total > 0 ? Math.min(100, Math.round((remaining / total) * 100)) : 0}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {m.creditsRenew} {renewDate}. {m.creditsNoRollover}
                {credits.reservedMicros > 0 && ` · ${formatCreditPrice(credits.reservedMicros)} ${m.creditsUnit} ${m.reserved}`}
              </p>
            </div>
          )}

          {configured && !configured.provider && <Warning text={m.notConfiguredProvider} />}
          {configured && !configured.storage && <Warning text={m.notConfiguredStorage} />}

          <Field data-invalid={!!promptError || undefined}>
            <FieldLabel htmlFor="img-prompt">{m.prompt}</FieldLabel>
            <Textarea
              id="img-prompt"
              rows={3}
              maxLength={2000}
              value={prompt}
              placeholder={m.promptPlaceholder}
              className="text-base sm:text-sm"
              onChange={(e) => setPrompt(e.target.value)}
            />
            {promptError && <FieldError>{promptError}</FieldError>}
          </Field>

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{m.aspect}</span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {ASPECTS.map((a) => (
                <Button
                  key={a}
                  type="button"
                  variant={aspect === a ? "default" : "outline"}
                  className="h-11 sm:h-9"
                  onClick={() => setAspect(a)}
                >
                  {m.aspects[a]}
                </Button>
              ))}
            </div>
            {aspect === "4:5" && <p className="text-xs text-muted-foreground">{m.aspect45Note}</p>}
          </div>

          {library && library.models.length > 1 && (
            <Field>
              <FieldLabel htmlFor="img-model">{m.quality}</FieldLabel>
              <Select value={modelId} onValueChange={(v) => v && setModelId(v)}>
                <SelectTrigger id="img-model" className="h-11 sm:h-9">
                  <SelectValue>
                    {(v: string) => {
                      const x = library.models.find((k) => k.id === v)
                      return x ? `${x.label} · ${formatCreditPrice(x.priceMicros)} ${m.perImage}` : v
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {library.models.map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.label} · {formatCreditPrice(x.priceMicros)} {m.perImage}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}

          <Field>
            <FieldLabel>{m.reference}</FieldLabel>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => void pickFile(e.target.files?.[0], false)}
            />
            {reference ? (
              <div className="flex items-center gap-3">
                <ReferenceThumb reference={reference} workspaceId={workspaceId} />
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
                    {m.referenceChange}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={clearReference}>
                    <X data-icon="inline-start" />
                    {m.referenceRemove}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={uploading || disabled} onClick={() => fileRef.current?.click()}>
                  {uploading ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Upload data-icon="inline-start" />}
                  {uploading ? m.uploading : m.referencePick}
                </Button>
                {products.length > 0 && (
                  <Select
                    value="__none__"
                    onValueChange={(v) => v && v !== "__none__" && setReference({ id: v, preview: null, fromProducts: true })}
                  >
                    <SelectTrigger className="h-11 sm:h-9 sm:w-64">
                      <SelectValue>{() => m.referenceFromProducts}</SelectValue>
                    </SelectTrigger>
                    <SelectContent className="max-h-[60svh]">
                      <SelectItem value="__none__">{m.referenceNone}</SelectItem>
                      {products.map((p) => (
                        <SelectItem key={p.id} value={p.id}>{p.label || p.id.slice(0, 8)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
            <FieldDescription>{m.referenceHelp}</FieldDescription>
          </Field>

          {reference && !reference.fromProducts && (
            <div className="flex flex-col gap-3 rounded-lg border px-3 py-3">
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={saveReference} onCheckedChange={setSaveReference} />
                {m.saveReference}
              </label>
              {saveReference && (
                <Input
                  value={productLabel}
                  maxLength={80}
                  placeholder={m.productLabel}
                  className="h-11 text-base sm:h-9 sm:text-sm"
                  onChange={(e) => setProductLabel(e.target.value)}
                />
              )}
            </div>
          )}

          <Button type="button" className="h-11 w-full sm:w-auto sm:self-end" disabled={disabled} onClick={() => void generate()}>
            {busy ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <ImagePlus data-icon="inline-start" />}
            {busy ? m.generating : m.generate}
            {model && !busy && <span className="opacity-80">· {formatCreditPrice(model.priceMicros)} {m.creditsUnit}</span>}
          </Button>

          {isSuperAdmin && workspaceId && <TopUp workspaceId={workspaceId} onDone={reload} />}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          {expiringSoon.length > 0 && (
            <Warning
              text={expiringSoon.length === 1 ? m.expiringBanner1 : m.expiringBanner.replace("{n}", String(expiringSoon.length))}
            />
          )}
          <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
            <TabsList className="w-full sm:w-fit">
              <TabsTrigger value="history">{m.tabs.history} ({history.length})</TabsTrigger>
              <TabsTrigger value="favorites">{m.tabs.favorites} ({favorites.length})</TabsTrigger>
              <TabsTrigger value="products">{m.tabs.products} ({products.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="history" className="pt-4">
              <AssetGrid items={history} empty={m.empty.history} workspaceId={workspaceId} onChanged={reload} onUseReference={setReference} />
            </TabsContent>
            <TabsContent value="favorites" className="pt-4">
              <AssetGrid items={favorites} empty={m.empty.favorites} workspaceId={workspaceId} onChanged={reload} onUseReference={setReference} />
            </TabsContent>
            <TabsContent value="products" className="flex flex-col gap-4 pt-4">
              <input
                ref={productFileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => void pickFile(e.target.files?.[0], true)}
              />
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={productLabel}
                  maxLength={80}
                  placeholder={m.productLabel}
                  className="h-11 text-base sm:h-9 sm:max-w-xs sm:text-sm"
                  onChange={(e) => setProductLabel(e.target.value)}
                />
                <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={uploading || disabled} onClick={() => productFileRef.current?.click()}>
                  {uploading ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Package data-icon="inline-start" />}
                  {m.addProduct}
                </Button>
              </div>
              <AssetGrid items={products} empty={m.empty.products} workspaceId={workspaceId} onChanged={reload} onUseReference={setReference} />
            </TabsContent>
          </Tabs>
          {library && (
            <p className="text-xs text-muted-foreground">
              {m.usage
                .replace("{fav}", String(library.storage.favoritesCount))
                .replace("{prod}", String(library.storage.productsCount))
                .replace("{mb}", `${usedMb} MB`)}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function Warning({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-dashed px-3 py-3 text-sm text-muted-foreground">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
      {text}
    </p>
  )
}

function ReferenceThumb({
  reference,
  workspaceId,
}: {
  reference: { id: string; preview: string | null; fromProducts: boolean }
  workspaceId: string | null
}) {
  const remote = useAssetObjectUrl(reference.id, workspaceId, !reference.preview)
  const src = reference.preview ?? remote
  return (
    <div className="size-16 shrink-0 overflow-hidden rounded-md border bg-muted">
      {src && <img src={src} alt="" className="size-full object-cover" />}
    </div>
  )
}

function AssetGrid({
  items,
  empty,
  workspaceId,
  onChanged,
  onUseReference,
}: {
  items: ContentAssetView[]
  empty: string
  workspaceId: string | null
  onChanged: () => Promise<void> | void
  onUseReference: (r: { id: string; preview: null; fromProducts: true }) => void
}) {
  if (items.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((a) => (
        <AssetCard key={a.id} asset={a} workspaceId={workspaceId} onChanged={onChanged} onUseReference={onUseReference} />
      ))}
    </div>
  )
}

function AssetCard({
  asset,
  workspaceId,
  onChanged,
  onUseReference,
}: {
  asset: ContentAssetView
  workspaceId: string | null
  onChanged: () => Promise<void> | void
  onUseReference: (r: { id: string; preview: null; fromProducts: true }) => void
}) {
  const src = useAssetObjectUrl(asset.id, workspaceId, asset.hasFile)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const shape = asset.cropTo ?? asset.aspect ?? "1:1"

  async function act(fn: () => Promise<unknown>, ok?: string) {
    if (busy) return
    setBusy(true)
    try {
      await fn()
      if (ok) toast.success(ok)
      await onChanged()
    } catch (err) {
      toast.error(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const expiry =
    asset.kind === "product" || asset.favorite
      ? m.noExpiry
      : asset.daysLeft === null
        ? null
        : asset.daysLeft <= 1
          ? m.expiresIn1
          : m.expiresIn.replace("{n}", String(asset.daysLeft))

  return (
    <div className="flex flex-col gap-2">
      <div className={cn("relative overflow-hidden rounded-lg border bg-muted", ASPECT_CLASS[shape])}>
        {asset.status === "processing" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-5 animate-spin" />
            {m.processing}
          </div>
        )}
        {asset.status === "failed" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-center text-xs text-muted-foreground">
            <AlertTriangle className="size-4 text-warning" />
            {asset.failureReason ? m.failures[asset.failureReason] : m.failed}
          </div>
        )}
        {src && <img src={src} alt={asset.prompt ?? asset.label ?? ""} className="size-full object-cover" />}
        {asset.status === "ready" && expiry && (
          <Badge
            variant={asset.daysLeft !== null && asset.daysLeft <= 7 && !asset.favorite && asset.kind !== "product" ? "destructive" : "secondary"}
            className="absolute left-2 top-2"
          >
            {expiry}
          </Badge>
        )}
      </div>
      <p className="line-clamp-2 text-xs text-muted-foreground">{asset.label ?? asset.prompt ?? ""}</p>
      <div className="flex flex-wrap gap-1">
        {asset.kind === "generated" && asset.status === "ready" && (
          <Button
            type="button"
            size="icon-lg"
            variant={asset.favorite ? "default" : "outline"}
            aria-label={asset.favorite ? m.unfavorite : m.favorite}
            title={asset.favorite ? m.unfavorite : m.favorite}
            disabled={busy}
            onClick={() => void act(() => patchAsset(asset.id, workspaceId, { favorite: !asset.favorite }), asset.favorite ? m.unfavorited : m.favorited)}
          >
            <Star />
          </Button>
        )}
        {asset.hasFile && (
          <Button
            type="button"
            size="icon-lg"
            variant="outline"
            aria-label={m.download}
            title={m.download}
            disabled={busy}
            onClick={() => void act(() => downloadAsset(asset, workspaceId))}
          >
            <Download />
          </Button>
        )}
        {asset.kind === "product" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => onUseReference({ id: asset.id, preview: null, fromProducts: true })}
          >
            {m.useAsReference}
          </Button>
        )}
        {asset.status !== "processing" && (
          <Button
            type="button"
            size="icon-lg"
            variant="ghost"
            aria-label={m.delete}
            title={m.delete}
            disabled={busy}
            onClick={() => setConfirm(true)}
          >
            <Trash2 />
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={m.deleteTitle}
        description={m.deleteBody}
        actionLabel={m.deleteConfirm}
        destructive
        busy={busy}
        onConfirm={async () => {
          await act(() => removeAsset(asset.id, workspaceId), m.deleted)
          setConfirm(false)
        }}
      />
    </div>
  )
}

function TopUp({ workspaceId, onDone }: { workspaceId: string; onDone: () => Promise<void> | void }) {
  const [amount, setAmount] = useState(String(MONTHLY_CREDITS))
  const [busy, setBusy] = useState(false)
  async function submit() {
    const value = Math.round(Number(amount) * 100) / 100
    if (!Number.isFinite(value) || value <= 0 || value > 2000 || busy) return
    setBusy(true)
    try {
      await topUp(workspaceId, value)
      toast.success(m.topUpDone)
      await onDone()
    } catch (err) {
      toast.error(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed px-3 py-3">
      <span className="text-sm font-medium">{m.topUpTitle}</span>
      <div className="flex gap-2">
        <Input
          type="number"
          inputMode="decimal"
          min={1}
          max={2000}
          step={1}
          value={amount}
          aria-label={m.topUpCredits}
          className="h-11 w-28 text-base sm:h-9 sm:text-sm"
          onChange={(e) => setAmount(e.target.value)}
        />
        <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={busy} onClick={() => void submit()}>
          {busy && <Loader2 className="animate-spin" data-icon="inline-start" />}
          {m.topUpButton}
        </Button>
      </div>
    </div>
  )
}
