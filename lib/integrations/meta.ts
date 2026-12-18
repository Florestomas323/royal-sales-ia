"use client"

import { useCallback, useEffect, useState } from "react"
import { auth } from "@/lib/firebase/client"
import type { MetaStatusResponse } from "@/lib/meta/api-response"
import type { ConnectionStatus, LeadType, MetaCampaignLink, MetaConnection } from "@/types"

/**
 * Meta connection state for a workspace, read through the server
 * (/api/meta/status). The browser never touches Meta nor the token: the
 * server validates META_ACCESS_TOKEN and returns only status + asset names.
 */
export interface MetaConnectionState {
  status: ConnectionStatus
  connection: MetaConnection | null
  loading: boolean
  /** User-facing error (Spanish) from the last check, if any. */
  error: string | null
  warnings: string[]
  refresh: () => Promise<void>
}

async function authHeaders(): Promise<HeadersInit> {
  const user = auth.currentUser
  if (!user) throw new Error("not_signed_in")
  const token = await user.getIdToken()
  return { Authorization: `Bearer ${token}` }
}

async function parse(res: Response): Promise<MetaStatusResponse> {
  if (!res.ok) {
    let code = `http_${res.status}`
    try {
      const body = (await res.json()) as { error?: string }
      if (body.error) code = body.error
    } catch {
      // keep http code
    }
    throw new Error(code)
  }
  return (await res.json()) as MetaStatusResponse
}

const GENERIC_ERROR = "No se pudo consultar Meta. Inténtalo de nuevo."

function messageFor(err: unknown): string {
  const code = err instanceof Error ? err.message : ""
  switch (code) {
    case "forbidden":
      return "No tienes permiso para ver la integración de este workspace."
    case "no_membership":
    case "missing_token":
    case "invalid_token":
    case "not_signed_in":
      return "Tu sesión no es válida. Vuelve a iniciar sesión."
    case "no_workspace":
      return "Tu cuenta no está asignada a ningún workspace."
    case "invalid_objective":
    case "missing_fields":
      return "Faltan datos para asignar la campaña."
    default:
      return GENERIC_ERROR
  }
}

export function useMetaConnection(workspaceId: string | null): MetaConnectionState {
  const [state, setState] = useState<Omit<MetaConnectionState, "refresh">>({
    status: "not_connected",
    connection: null,
    loading: Boolean(workspaceId),
    error: null,
    warnings: [],
  })

  const refresh = useCallback(async () => {
    if (!workspaceId) {
      setState({ status: "not_connected", connection: null, loading: false, error: null, warnings: [] })
      return
    }
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const res = await fetch(`/api/meta/status?workspaceId=${encodeURIComponent(workspaceId)}`, {
        headers: await authHeaders(),
        cache: "no-store",
      })
      const body = await parse(res)
      setState({
        status: body.connection?.status ?? (body.connected ? "connected" : "not_connected"),
        connection: body.connection,
        loading: false,
        error: body.message,
        warnings: body.warnings,
      })
    } catch (err) {
      console.error("[meta] status failed:", err instanceof Error ? err.message : "unknown")
      setState({ status: "error", connection: null, loading: false, error: messageFor(err), warnings: [] })
    }
  }, [workspaceId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return { ...state, refresh }
}

/**
 * Manual "Sincronizar Meta": the server re-reads Meta and persists the
 * result for the workspace. Optionally sets the preferred ad account / page.
 */
/* -------------------------------------------------------------------------- */
/*  Campaign → workspace links                                                */
/* -------------------------------------------------------------------------- */

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let code = `http_${res.status}`
    try {
      const body = (await res.json()) as { error?: string }
      if (body.error) code = body.error
    } catch {
      // keep http code
    }
    throw new Error(code)
  }
  return (await res.json()) as T
}

/**
 * Links visible to the caller. Super admin omits `workspaceId` to get them
 * all; the server ignores any workspace the caller is not a member of.
 */
/**
 * Explicit sync of local campaign mirrors (POST, manage permission). Called by
 * Integraciones for admins; readers just list. Errors are swallowed — the
 * list must load even if the sync cannot run.
 */
export async function reconcileCampaignLinks(workspaceId?: string | null): Promise<MetaCampaignLink[] | null> {
  try {
    const res = await fetch("/api/meta/campaign-links", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      body: JSON.stringify({ action: "reconcile", ...(workspaceId ? { workspaceId } : {}) }),
    })
    const body = await parseJson<{ links: MetaCampaignLink[] }>(res)
    return body.links
  } catch {
    return null
  }
}

export async function fetchCampaignLinks(workspaceId?: string | null): Promise<MetaCampaignLink[]> {
  try {
    const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""
    const res = await fetch(`/api/meta/campaign-links${query}`, {
      headers: await authHeaders(),
      cache: "no-store",
    })
    const body = await parseJson<{ links: MetaCampaignLink[] }>(res)
    return body.links
  } catch (err) {
    throw new Error(messageFor(err))
  }
}

/** Assign or reassign a Meta campaign to a workspace. */
export async function assignCampaign(input: {
  metaCampaignId: string
  workspaceId: string
  objective: LeadType
  active?: boolean
  metaCampaignName?: string | null
  metaCampaignStatus?: string | null
  adAccountId?: string | null
}): Promise<MetaCampaignLink> {
  try {
    const res = await fetch("/api/meta/campaign-links", {
      method: "POST",
      headers: { ...(await authHeaders()), "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
    const body = await parseJson<{ link: MetaCampaignLink }>(res)
    return body.link
  } catch (err) {
    throw new Error(messageFor(err))
  }
}

/** Remove an assignment. Leads already created keep their workspace. */
export async function unassignCampaign(metaCampaignId: string): Promise<void> {
  try {
    const res = await fetch(`/api/meta/campaign-links?campaignId=${encodeURIComponent(metaCampaignId)}`, {
      method: "DELETE",
      headers: await authHeaders(),
    })
    await parseJson<{ ok: boolean }>(res)
  } catch (err) {
    throw new Error(messageFor(err))
  }
}

/**
 * "Quitar del workspace" from Campañas: removes the campaign's link (if this
 * workspace owns it) and its local mirror, orphans included. Nothing is
 * touched in Meta; leads already created stay where they are.
 */
export async function removeCampaignFromWorkspace(input: {
  metaCampaignId: string
  workspaceId: string
  localCampaignId?: string | null
}): Promise<void> {
  const q = new URLSearchParams({ campaignId: input.metaCampaignId, workspaceId: input.workspaceId })
  if (input.localCampaignId) q.set("localCampaignId", input.localCampaignId)
  try {
    const res = await fetch(`/api/meta/campaign-links?${q.toString()}`, {
      method: "DELETE",
      headers: await authHeaders(),
    })
    await parseJson<{ ok: boolean }>(res)
  } catch (err) {
    throw new Error(messageFor(err))
  }
}

export async function syncMetaConnection(
  workspaceId: string,
  selection: { adAccountId?: string | null; pageId?: string | null } = {},
): Promise<MetaStatusResponse> {
  try {
    const res = await fetch("/api/meta/sync", {
      method: "POST",
      headers: { ...(await authHeaders()), "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, ...selection }),
    })
    return await parse(res)
  } catch (err) {
    throw new Error(messageFor(err))
  }
}
