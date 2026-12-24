import {and, desc, eq} from 'drizzle-orm';
import {
  ProjectRole,
  type CreateProjectInput,
  type ProjectMemberRecord,
  type ProjectRecord,
  type ProjectRepository,
  type ProjectWithMemberRole,
  type UpdateProjectInput,
} from '@fallbackx/core';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import type {FallbackXDatabase} from '../drizzle';
import {projectMembers, projects} from '../schema';
import {isPgUniqueViolation} from './pg-errors';

function toDomainRole(role: string): ProjectRole {
  switch (role) {
    case ProjectRole.OWNER:
      return ProjectRole.OWNER;
    case ProjectRole.ADMIN:
      return ProjectRole.ADMIN;
    case ProjectRole.MEMBER:
      return ProjectRole.MEMBER;
    default:
      return ProjectRole.VIEWER;
  }
}

export class DrizzleProjectRepository implements ProjectRepository {
  constructor(private readonly db: FallbackXDatabase) {}

  async createWithOwner(input: CreateProjectInput): Promise<{
    project: ProjectRecord;
    membership: ProjectMemberRecord;
  }> {
    try {
      return await this.db.transaction(async (tx) => {
        const [project] = await tx
          .insert(projects)
          .values({
            ownerUserId: input.ownerUserId,
            name: input.name,
            slug: input.slug,
            description: input.description,
          })
          .returning();

        if (!project) {
          throw new Error('Failed to insert project');
        }

        const [membership] = await tx
          .insert(projectMembers)
          .values({
            projectId: project.id,
            userId: input.ownerUserId,
            role: ProjectRole.OWNER,
          })
          .returning();

        if (!membership) {
          throw new Error('Failed to insert project owner membership');
        }

        return {
          project,
          membership: {
            ...membership,
            role: toDomainRole(membership.role),
          },
        };
      });
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new GatewayError(
          'A project with this slug already exists in your account',
          GatewayErrorCode.CONFLICT,
          409,
          true,
        );
      }
      throw error;
    }
  }

  async findById(id: string): Promise<ProjectRecord | null> {
    const rows = await this.db.select().from(projects).where(eq(projects.id, id)).limit(1);
    return rows[0] ?? null;
  }

  async findByIdForUser(
    projectId: string,
    userId: string,
  ): Promise<ProjectWithMemberRole | null> {
    const rows = await this.db
      .select({
        project: projects,
        role: projectMembers.role,
      })
      .from(projectMembers)
      .innerJoin(projects, eq(projectMembers.projectId, projects.id))
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      project: row.project,
      role: toDomainRole(row.role),
    };
  }

  async listForUser(userId: string): Promise<ProjectWithMemberRole[]> {
    const rows = await this.db
      .select({
        project: projects,
        role: projectMembers.role,
      })
      .from(projectMembers)
      .innerJoin(projects, eq(projectMembers.projectId, projects.id))
      .where(eq(projectMembers.userId, userId))
      .orderBy(desc(projects.createdAt));

    return rows.map((row) => ({
      project: row.project,
      role: toDomainRole(row.role),
    }));
  }

  async update(projectId: string, input: UpdateProjectInput): Promise<ProjectRecord | null> {
    const [updated] = await this.db
      .update(projects)
      .set({
        ...(input.name !== undefined ? {name: input.name} : {}),
        ...(input.description !== undefined ? {description: input.description} : {}),
        ...(input.isActive !== undefined ? {isActive: input.isActive} : {}),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning();

    return updated ?? null;
  }

  async delete(projectId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(projects)
      .where(eq(projects.id, projectId))
      .returning({id: projects.id});

    return deleted.length > 0;
  }
}
