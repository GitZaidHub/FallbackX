import {ProjectRole} from './types';

export enum ProjectPermission {
  PROJECT_READ = 'project:read',
  PROJECT_UPDATE = 'project:update',
  PROJECT_DELETE = 'project:delete',
  API_KEY_READ = 'api_key:read',
  API_KEY_CREATE = 'api_key:create',
  API_KEY_REVOKE = 'api_key:revoke',
  AUDIT_LOG_READ = 'audit_log:read',
  ROUTING_READ = 'routing:read',
  ROUTING_UPDATE = 'routing:update',
}

const ROLE_PERMISSIONS: Readonly<Record<ProjectRole, ReadonlySet<ProjectPermission>>> = {
  [ProjectRole.OWNER]: new Set([
    ProjectPermission.PROJECT_READ,
    ProjectPermission.PROJECT_UPDATE,
    ProjectPermission.PROJECT_DELETE,
    ProjectPermission.API_KEY_READ,
    ProjectPermission.API_KEY_CREATE,
    ProjectPermission.API_KEY_REVOKE,
    ProjectPermission.AUDIT_LOG_READ,
    ProjectPermission.ROUTING_READ,
    ProjectPermission.ROUTING_UPDATE,
  ]),
  [ProjectRole.ADMIN]: new Set([
    ProjectPermission.PROJECT_READ,
    ProjectPermission.PROJECT_UPDATE,
    ProjectPermission.API_KEY_READ,
    ProjectPermission.API_KEY_CREATE,
    ProjectPermission.API_KEY_REVOKE,
    ProjectPermission.AUDIT_LOG_READ,
    ProjectPermission.ROUTING_READ,
    ProjectPermission.ROUTING_UPDATE,
  ]),
  [ProjectRole.MEMBER]: new Set([
    ProjectPermission.PROJECT_READ,
    ProjectPermission.API_KEY_READ,
    ProjectPermission.ROUTING_READ,
  ]),
  [ProjectRole.VIEWER]: new Set([
    ProjectPermission.PROJECT_READ,
    ProjectPermission.ROUTING_READ,
  ]),
};

export function hasProjectPermission(
  role: ProjectRole,
  permission: ProjectPermission,
): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}
