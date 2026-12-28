/**
 * Shared error type for the settings-page upgrade route. Lives in its own
 * module so panel-rpc.ts can import it directly; it has no local imports, so
 * there is no import cycle with upgrade-rpc.ts.
 *
 * @module @aiwayds/dsh-feishu/upgrade-error
 */

/** Every failure from check/run carries a short machine-readable code. */
export class UpgradeRpcError extends Error {
  code: string
  details?: Record<string, unknown>
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'UpgradeRpcError'
    this.code = code
    this.details = details
  }
}
