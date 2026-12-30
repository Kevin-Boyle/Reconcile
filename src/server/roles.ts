export const ROLES = {
  account_owner: "Account owner",
  billing_specialist: "Billing specialist",
  controller: "Controller",
  cfo: "CFO",
  auditor: "Auditor",
} as const;

export type Role = keyof typeof ROLES;

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && Object.hasOwn(ROLES, value);
}

/** The name of a role inside a sentence. */
export const roleName = (role: Role) => (role === "cfo" ? "CFO" : ROLES[role].toLowerCase());
