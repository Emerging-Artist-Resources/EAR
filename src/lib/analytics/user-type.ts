export type AnalyticsUserType = "anonymous" | "member" | "admin"

const ADMIN_ROLES = new Set(["ADMIN", "REVIEWER", "EDITOR"])

export function analyticsUserType(role: string | undefined, isAuthed: boolean): AnalyticsUserType {
  if (!isAuthed) return "anonymous"
  if (role && ADMIN_ROLES.has(role)) return "admin"
  return "member"
}
