import { NextResponse } from "next/server"
import { authorizeImages } from "@/lib/content-lab/images/route-auth"
import { costMicros, findModel, isAspect, parsePriceOverrides, DEFAULT_MODEL_ID } from "@/lib/content-lab/images/catalog"
import {
  attachProviderRequest, createJob, failJob, getAsset, keepAsProduct, markReferenceUsed, toView,
} from "@/lib/content-lab/images/assets"
import { isHiggsfieldConfigured, submitGeneration, uploadReference } from "@/lib/content-lab/images/higgsfield"
import { isBlobConfigured, readPrivateBytes } from "@/lib/content-lab/images/storage"
import { REFERENCE_CONTENT_TYPES, REFERENCE_MAX_BYTES, isSafeId } from "@/lib/content-lab/images/policy"
import { containsForbiddenData } from "@/lib/content-lab/prompt"

/**
 * POST /api/content-lab/images — starts ONE image generation.
 *
 * Body: { workspaceId? (super_admin only), prompt, aspect, modelId?,
 *         referenceAssetId?, saveReference? , referenceLabel? }
 *
 * Order matters:
 *  1. auth + workspace from memberships (route-auth.ts);
 *  2. validation (prompt, aspect, model, reference belongs to THIS workspace);
 *  3. job document + credit reservation in ONE transaction (402 when the
 *     month's credits are spent, 429 with too many jobs in flight);
 *  4. reference bytes → Higgsfield upload URL (their mechanism, never our
 *     token); submit with Idempotency-Key = asset id;
 *  5. any failure after the reservation fails the job AND refunds it.
 *
 * The response is 202 with the job; the browser polls GET /assets/[id].
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const PROMPT_MAX = 2000

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : ""
}

export async function POST(request: Request) {
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 })
  }

  const auth = await authorizeImages(request, body.workspaceId)
  if (!auth.ok) return auth.response
  const { workspaceId, user } = auth

  if (!isHiggsfieldConfigured()) return NextResponse.json({ error: "provider_not_configured" }, { status: 503 })
  if (!isBlobConfigured()) return NextResponse.json({ error: "storage_not_configured" }, { status: 503 })

  const prompt = str(body.prompt, PROMPT_MAX).trim()
  if (prompt.length < 3) return NextResponse.json({ error: "invalid_prompt" }, { status: 400 })
  // Same defence as text generation: no secrets or personal data to the provider.
  if (containsForbiddenData(prompt)) return NextResponse.json({ error: "forbidden_content" }, { status: 400 })

  if (!isAspect(body.aspect)) return NextResponse.json({ error: "invalid_aspect" }, { status: 400 })
  const aspect = body.aspect
  const model = findModel(body.modelId ?? DEFAULT_MODEL_ID)
  if (!model) return NextResponse.json({ error: "invalid_model" }, { status: 400 })
  const mapping = model.aspects[aspect]

  // Reference: must be an asset of THIS workspace (the lookup is scoped to its
  // own subcollection), a reference or a product, ready, and a valid image.
  let reference: Awaited<ReturnType<typeof getAsset>> = null
  if (body.referenceAssetId !== undefined && body.referenceAssetId !== null && body.referenceAssetId !== "") {
    if (!isSafeId(body.referenceAssetId)) return NextResponse.json({ error: "invalid_reference" }, { status: 400 })
    reference = await getAsset(workspaceId, body.referenceAssetId)
    if (!reference) return NextResponse.json({ error: "reference_not_found" }, { status: 404 })
    const r = reference.doc
    if ((r.kind !== "reference" && r.kind !== "product") || r.status !== "ready" || !r.blobPathname) {
      return NextResponse.json({ error: "invalid_reference" }, { status: 400 })
    }
    if (!r.contentType || !(REFERENCE_CONTENT_TYPES as readonly string[]).includes(r.contentType)) {
      return NextResponse.json({ error: "invalid_reference" }, { status: 400 })
    }
  }

  const overrides = parsePriceOverrides(process.env.HIGGSFIELD_PRICE_OVERRIDES_USD)
  const price = costMicros(model, aspect, overrides)

  const job = await createJob({
    workspaceId,
    userId: user.membership.userId,
    prompt,
    modelId: model.id,
    aspect,
    providerAspect: mapping.provider,
    cropTo: mapping.cropTo,
    costMicros: price,
    referenceAssetId: reference?.id ?? null,
  })
  if (!job.ok) {
    return NextResponse.json(
      { error: job.reason },
      { status: job.reason === "insufficient_credits" ? 402 : 429 },
    )
  }

  // From here the credits are reserved: every failure must refund them.
  try {
    const input: Record<string, unknown> = {
      prompt,
      resolution: model.resolution,
      aspect_ratio: mapping.provider,
    }
    if (reference?.doc.blobPathname) {
      const file = await readPrivateBytes(reference.doc.blobPathname, REFERENCE_MAX_BYTES)
      if (!file) {
        await failJob(workspaceId, job.assetId, "submit_failed")
        return NextResponse.json({ error: "reference_unreadable" }, { status: 409 })
      }
      const uploaded = await uploadReference(file.bytes, reference.doc.contentType as string)
      if (!uploaded.ok) {
        console.warn(`[content-images] reference upload failed: ${uploaded.kind}`)
        await failJob(workspaceId, job.assetId, "submit_failed")
        return NextResponse.json({ error: "provider_error", kind: uploaded.kind }, { status: 502 })
      }
      input.image_urls = [uploaded.data]
    }

    const submitted = await submitGeneration(reference ? model.editPath : model.textPath, input, job.assetId)
    if (!submitted.ok) {
      console.warn(`[content-images] submit failed: ${submitted.kind}`)
      await failJob(workspaceId, job.assetId, "submit_failed")
      return NextResponse.json({ error: "provider_error", kind: submitted.kind }, { status: 502 })
    }
    await attachProviderRequest(workspaceId, job.assetId, submitted.data.requestId, submitted.data.statusUrl)
  } catch (err) {
    console.error("[content-images] unexpected:", err instanceof Error ? err.message : "unknown")
    await failJob(workspaceId, job.assetId, "submit_failed").catch(() => undefined)
    return NextResponse.json({ error: "internal_error" }, { status: 500 })
  }

  // Reference bookkeeping never fails the generation that already started.
  let referenceSaved: boolean | null = null
  if (reference && reference.doc.kind === "reference") {
    if (body.saveReference === true) {
      const kept = await keepAsProduct(workspaceId, reference.id, str(body.referenceLabel, 80).trim() || null)
        .catch(() => ({ ok: false as const, reason: "storage_failed" }))
      referenceSaved = kept.ok
      if (!kept.ok) {
        await markReferenceUsed(workspaceId, reference.id).catch(() => undefined)
        const created = await getAsset(workspaceId, job.assetId)
        return NextResponse.json(
          { ok: true, asset: created ? toView(created.id, created.doc) : null, referenceSaved: false, referenceError: kept.reason },
          { status: 202 },
        )
      }
    } else {
      await markReferenceUsed(workspaceId, reference.id).catch(() => undefined)
    }
  }

  const created = await getAsset(workspaceId, job.assetId)
  return NextResponse.json(
    { ok: true, asset: created ? toView(created.id, created.doc) : null, referenceSaved },
    { status: 202 },
  )
}
