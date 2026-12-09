/**
 * Profile identity for the status-card header: the dsh launcher publishes the
 * launched profile name through cordis `profileContext.name` (and the same
 * value as `DSH_PROFILE` in the launch environment). Everything here is a
 * structural, defensive read — no hard dependency on the host's profile
 * service — so a minimal profile or a test fake simply renders no profile
 * label instead of crashing the card build.
 */

import { basename } from 'node:path'

/** Minimal cordis context seam used here. */
export interface ProfileContextLike {
  get(name: string): unknown
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Resolve the display label of the profile hosting this plugin, following the
 * host's own identity ladder: `profileContext.name` → `DSH_PROFILE` →
 * `basename(profileContext.dir)` → `basename(DSH_PROFILE_DIR)`. All reads are
 * wrapped — a throwing `ctx.get` (peers not declared with `inject`) degrades
 * to the next rung instead of breaking card rendering. undefined when nothing
 * resolves; the caller then omits the label from the header subtitle.
 */
export function resolveProfileLabel(ctx: ProfileContextLike, env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    const profile = ctx.get('profileContext') as { name?: unknown; dir?: unknown } | undefined
    const fromName = nonEmpty(profile?.name)
    if (fromName !== undefined) return fromName
    const fromEnv = nonEmpty(env.DSH_PROFILE)
    if (fromEnv !== undefined) return fromEnv
    const dir = nonEmpty(profile?.dir)
    if (dir !== undefined) {
      const base = basename(dir)
      if (base !== '' && base !== '.') return base
    }
    const envDir = nonEmpty(env.DSH_PROFILE_DIR)
    if (envDir !== undefined) {
      const base = basename(envDir)
      if (base !== '' && base !== '.') return base
    }
  } catch {
    // Structural read of an optional peer — never surface a failure here.
  }
  return undefined
}
