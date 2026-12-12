import type { ActuatorDef, Action, Role } from "./model";

type Grant = "yes" | "limited" | "no";

// Mirrors the "Initial role based access matrix" in the design report.
const MATRIX: Record<Action, Record<Role, Grant>> = {
  ack: { admin: "yes", operator: "yes", specialist: "yes", technician: "yes", viewer: "no" },
  switch: { admin: "yes", operator: "yes", specialist: "limited", technician: "limited", viewer: "no" },
  editProfile: { admin: "yes", operator: "no", specialist: "yes", technician: "no", viewer: "no" },
  changeMode: { admin: "yes", operator: "no", specialist: "no", technician: "no", viewer: "no" },
  viewAudit: { admin: "yes", operator: "limited", specialist: "limited", technician: "limited", viewer: "no" },
  manageUsers: { admin: "yes", operator: "no", specialist: "no", technician: "no", viewer: "no" },
};

// "Limited" = within an assigned scope. Specialists handle water delivery,
// technicians handle pumps/fans for maintenance.
const SCOPE: Partial<Record<Role, ActuatorDef["group"][]>> = {
  specialist: ["irrigation"],
  technician: ["pumps", "climate"],
};

export const ROLES: { id: Role; label: string }[] = [
  { id: "admin", label: "Manager / Admin" },
  { id: "operator", label: "Greenhouse operator" },
  { id: "specialist", label: "Crop specialist" },
  { id: "technician", label: "Maintenance technician" },
  { id: "viewer", label: "Viewer" },
];

export const roleLabel = (r: Role) => ROLES.find((x) => x.id === r)?.label ?? r;

export function can(role: Role, action: Action, actuator?: ActuatorDef): boolean {
  const g = MATRIX[action][role];
  if (g === "no") return false;
  if (g === "yes") return true;
  if (action === "switch" && actuator) return SCOPE[role]?.includes(actuator.group) ?? false;
  return true; // limited, unscoped (e.g. the UI asking "any switching at all?")
}

export function permissionsFor(role: Role): Record<Action, boolean> {
  return Object.fromEntries(
    (Object.keys(MATRIX) as Action[]).map((a) => [a, can(role, a)]),
  ) as Record<Action, boolean>;
}

// ---- Portals: what each role's UI shows ------------------------------------
// The API above still enforces every action; this only decides what each role sees,
// so nobody is shown tabs or controls they can't use.

export type Page = "monitoring" | "surveillance" | "users" | "crops";
export type ActivityTab = "alerts" | "commands" | "audit" | "profiles";

export interface Portal {
  name: string;
  pages: Page[];
  tabs: ActivityTab[];
  /** Mode switch (manual / rules / ML control). */
  modeControl: boolean;
}

export const PORTAL: Record<Role, Portal> = {
  admin: { name: "Manager console", pages: ["monitoring", "crops", "surveillance", "users"], tabs: ["alerts", "commands", "audit", "profiles"], modeControl: true },
  operator: { name: "Operator portal", pages: ["monitoring", "surveillance"], tabs: ["alerts", "commands"], modeControl: false },
  specialist: { name: "Crop specialist portal", pages: ["monitoring", "crops"], tabs: ["alerts", "profiles"], modeControl: false },
  technician: { name: "Maintenance portal", pages: ["monitoring"], tabs: ["alerts", "commands"], modeControl: false },
  viewer: { name: "Viewer", pages: ["monitoring"], tabs: ["alerts"], modeControl: false },
};
