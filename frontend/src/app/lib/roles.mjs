/** @typedef {'ADMIN' | 'SUPERVISOR' | 'EMPLOYEE'} Role */

/** @param {unknown} role @returns {role is Role} */
export function isWorkspaceRole(role) {
  return role === 'ADMIN' || role === 'SUPERVISOR' || role === 'EMPLOYEE';
}

/** @param {readonly unknown[]} roles @returns {Role[]} */
export function getWorkspaceRoles(roles) {
  return [...new Set(roles.filter(isWorkspaceRole))];
}

/** @param {readonly string[]} [roles] */
export function isAdminRole(roles = []) {
  return roles.length === 1 && roles[0] === 'ADMIN';
}

/** @param {readonly string[]} [roles] */
export function isSupervisorRole(roles = []) {
  return roles.length === 1 && roles[0] === 'SUPERVISOR';
}

/** @param {readonly string[]} [roles] */
export function canManageTasks(roles = []) {
  return isAdminRole(roles) || isSupervisorRole(roles);
}

/** @param {Role} role */
export function formatRoleName(role) {
  if (role === 'ADMIN') return 'Owner';
  return role === 'SUPERVISOR' ? 'Supervisor' : 'Employee';
}

/** @param {readonly string[]} roles */
export function formatRoleNames(roles) {
  return getWorkspaceRoles(roles).map(formatRoleName).join(', ');
}
