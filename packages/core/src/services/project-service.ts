import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import {hasProjectPermission, ProjectPermission} from '../permissions';
import type {
  AuditLogRepository,
  ProjectRepository,
  ProjectWithMemberRole,
  UpdateProjectInput,
} from '../repositories';
import {
  toPublicAuditLog,
  type ProjectWithRole,
  type PublicAuditLog,
  type RequestContext,
} from '../types';

export interface ProjectServiceDependencies {
  projectRepository: ProjectRepository;
  auditLogRepository: AuditLogRepository;
}

export interface CreateProjectCommand {
  name: string;
  slug?: string;
  description?: string | null;
}

function slugify(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  return normalized || 'project';
}

function toProjectWithRole(entry: ProjectWithMemberRole): ProjectWithRole {
  return {
    id: entry.project.id,
    ownerUserId: entry.project.ownerUserId,
    name: entry.project.name,
    slug: entry.project.slug,
    description: entry.project.description,
    isActive: entry.project.isActive,
    role: entry.role,
    createdAt: entry.project.createdAt.toISOString(),
    updatedAt: entry.project.updatedAt.toISOString(),
  };
}

export class ProjectService {
  private readonly projects: ProjectRepository;
  private readonly auditLogs: AuditLogRepository;

  constructor(deps: ProjectServiceDependencies) {
    this.projects = deps.projectRepository;
    this.auditLogs = deps.auditLogRepository;
  }

  async requireMembershipWithPermission(
    userId: string,
    projectId: string,
    permission: ProjectPermission,
  ): Promise<ProjectWithMemberRole> {
    const entry = await this.projects.findByIdForUser(projectId, userId);

    // Return 404 when caller is not a member so other tenants' project IDs are not leaked.
    if (!entry) {
      throw new GatewayError('Project not found', GatewayErrorCode.NOT_FOUND, 404, true);
    }

    if (!hasProjectPermission(entry.role, permission)) {
      throw new GatewayError(
        'Insufficient project permissions',
        GatewayErrorCode.FORBIDDEN,
        403,
        true,
      );
    }

    return entry;
  }

  async createProject(
    userId: string,
    command: CreateProjectCommand,
    ctx: RequestContext = {},
  ): Promise<ProjectWithRole> {
    const slug = slugify(command.slug ?? command.name);

    const {project, membership} = await this.projects.createWithOwner({
      ownerUserId: userId,
      name: command.name.trim(),
      slug,
      description: command.description?.trim() ?? null,
    });

    await this.auditLogs.record({
      projectId: project.id,
      actorUserId: userId,
      action: 'project.created',
      resourceType: 'project',
      resourceId: project.id,
      requestId: ctx.requestId ?? null,
      ipAddress: ctx.ipAddress ?? null,
      metadata: {slug: project.slug, name: project.name},
    });

    return toProjectWithRole({project, role: membership.role});
  }

  async listProjects(userId: string): Promise<ProjectWithRole[]> {
    const entries = await this.projects.listForUser(userId);
    return entries.map(toProjectWithRole);
  }

  async getProject(userId: string, projectId: string): Promise<ProjectWithRole> {
    const entry = await this.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.PROJECT_READ,
    );
    return toProjectWithRole(entry);
  }

  async updateProject(
    userId: string,
    projectId: string,
    input: UpdateProjectInput,
    ctx: RequestContext = {},
  ): Promise<ProjectWithRole> {
    const existing = await this.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.PROJECT_UPDATE,
    );

    const updated = await this.projects.update(projectId, {
      ...(input.name !== undefined ? {name: input.name.trim()} : {}),
      ...(input.description !== undefined
        ? {description: input.description === null ? null : input.description.trim()}
        : {}),
      ...(input.isActive !== undefined ? {isActive: input.isActive} : {}),
    });

    if (!updated) {
      throw new GatewayError('Project not found', GatewayErrorCode.NOT_FOUND, 404, true);
    }

    await this.auditLogs.record({
      projectId: updated.id,
      actorUserId: userId,
      action: 'project.updated',
      resourceType: 'project',
      resourceId: updated.id,
      requestId: ctx.requestId ?? null,
      ipAddress: ctx.ipAddress ?? null,
      metadata: {
        updatedFields: Object.keys(input),
      },
    });

    return toProjectWithRole({project: updated, role: existing.role});
  }

  async deleteProject(
    userId: string,
    projectId: string,
    ctx: RequestContext = {},
  ): Promise<void> {
    await this.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.PROJECT_DELETE,
    );

    const deleted = await this.projects.delete(projectId);
    if (!deleted) {
      throw new GatewayError('Project not found', GatewayErrorCode.NOT_FOUND, 404, true);
    }

    await this.auditLogs.record({
      projectId: null,
      actorUserId: userId,
      action: 'project.deleted',
      resourceType: 'project',
      resourceId: projectId,
      requestId: ctx.requestId ?? null,
      ipAddress: ctx.ipAddress ?? null,
      metadata: {deletedProjectId: projectId},
    });
  }

  async listAuditLogs(
    userId: string,
    projectId: string,
    limit = 50,
  ): Promise<PublicAuditLog[]> {
    await this.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.AUDIT_LOG_READ,
    );

    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 200);
    const logs = await this.auditLogs.listByProject(projectId, safeLimit);
    return logs.map(toPublicAuditLog);
  }
}
