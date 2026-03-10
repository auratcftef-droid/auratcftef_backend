import { prisma } from '@infrastructure/prisma/connection';
import { UserRole } from '@prisma/client';
import { PasswordService } from '@shared/utils/password';
import { logger } from '@shared/utils/logger';

interface PaginationOptions {
    page: number;
    limit: number;
}

interface UserFilters {
    search?: string;
    role?: UserRole;
    status?: string;
    subscription?: string;
}

interface ManagerFilters {
    role?: UserRole;
    team?: string;
    performance?: string;
}

export class UserManagementService {
    /**
     * Get all users with filtering
     */
    static async getAllUsers(pagination: PaginationOptions, filters: UserFilters) {
        const { page, limit } = pagination;
        const skip = (page - 1) * limit;

        const where: any = {};

        if (filters.search) {
            where.OR = [
                { firstName: { contains: filters.search, mode: 'insensitive' } },
                { lastName: { contains: filters.search, mode: 'insensitive' } },
                { email: { contains: filters.search, mode: 'insensitive' } }
            ];
        }

        if (filters.role && (filters.role as string) !== 'all') {
            const roleMap: { [key: string]: string } = {
                'USER': 'STUDENT',
                'STUDENT': 'STUDENT',
                'ADMIN': 'ADMIN',
                'JUNIOR_MANAGER': 'JUNIOR_MANAGER',
                'SENIOR_MANAGER': 'SENIOR_MANAGER'
            };
            const mappedRole = roleMap[filters.role] || filters.role;
            where.role = mappedRole;
        }

        if (filters.status && filters.status !== 'all') {
            where.status = filters.status;
        }

        if (filters.subscription && filters.subscription !== 'all') {
            where.subscriptionTier = filters.subscription;
        }

        const [users, total] = await Promise.all([
            prisma.user.findMany({
                where,
                skip,
                take: limit,
                orderBy: { createdAt: 'desc' },
                select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    email: true,
                    role: true,
                    status: true,
                    subscriptionTier: true,
                    createdAt: true,
                    lastLoginAt: true,
                    _count: {
                        select: {
                            courseEnrollments: true,
                            testAttempts: true
                        }
                    }
                }
            }),
            prisma.user.count({ where })
        ]);

        return {
            users,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit)
            }
        };
    }

    /**
     * Get managers list
     */
    static async getManagers(filters: ManagerFilters) {
        const where: any = {
            role: {
                in: [UserRole.JUNIOR_MANAGER, UserRole.SENIOR_MANAGER]
            }
        };

        if (filters.role) {
            where.role = filters.role;
        }

        const managers = await prisma.user.findMany({
            where,
            select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
                role: true,
                status: true,
                createdAt: true,
                lastLoginAt: true,
                _count: {
                    select: {
                        createdCourses: true,
                        createdTests: true,
                        createdLiveSessions: true,
                        posts: true
                    }
                }
            },
            orderBy: { createdAt: 'desc' }
        });

        return managers;
    }

    /**
     * Create new manager
     */
    static async createManager(managerData: any, createdById: string) {
        const hashedPassword = await PasswordService.hashPassword(managerData.password);

        const manager = await prisma.user.create({
            data: {
                email: managerData.email,
                passwordHash: hashedPassword,
                firstName: managerData.firstName,
                lastName: managerData.lastName,
                role: managerData.role,
                phone: managerData.phone || null,
                status: 'ACTIVE',
                subscriptionTier: 'FREE'
            }
        });

        // Log the creation
        await prisma.auditLog.create({
            data: {
                userId: createdById,
                action: 'CREATE',
                resource: 'users',
                resourceId: manager.id,
                newValues: {
                    email: manager.email,
                    role: manager.role,
                    firstName: manager.firstName,
                    lastName: manager.lastName
                }
            }
        });

        return manager;
    }

    /**
     * Update manager
     */
    static async updateManager(managerId: string, updateData: any, updatedById: string) {
        const oldManager = await prisma.user.findUnique({
            where: { id: managerId }
        });

        if (!oldManager) {
            throw new Error('Manager not found');
        }

        // Prepare update data
        const updatePayload: any = {
            firstName: updateData.firstName,
            lastName: updateData.lastName,
            email: updateData.email,
        };

        if (updateData.hasOwnProperty('phone')) {
            updatePayload.phone = (updateData.phone && updateData.phone.trim()) ? updateData.phone.trim() : null;
        }

        if (updateData.password) {
            const bcrypt = require('bcryptjs');
            updatePayload.passwordHash = await bcrypt.hash(updateData.password, 10);
        }

        if (updateData.role) {
            updatePayload.role = updateData.role;
        }

        if (updateData.status) {
            updatePayload.status = updateData.status;
        }

        Object.keys(updatePayload).forEach(key => {
            if (updatePayload[key] === undefined) {
                delete updatePayload[key];
            }
        });

        const manager = await prisma.user.update({
            where: { id: managerId },
            data: updatePayload
        });

        await prisma.auditLog.create({
            data: {
                userId: updatedById,
                action: 'UPDATE',
                resource: 'users',
                resourceId: managerId,
                oldValues: oldManager,
                newValues: updatePayload
            }
        });

        return manager;
    }

    /**
     * Delete manager
     */
    static async deleteManager(managerId: string, deletedById: string) {
        try {
            const manager = await prisma.user.findUnique({
                where: { id: managerId }
            });

            if (!manager) {
                logger.warn('Manager not found for deletion', { managerId, deletedById });
                throw new Error('Manager not found');
            }

            if (manager.role !== 'JUNIOR_MANAGER' && manager.role !== 'SENIOR_MANAGER') {
                logger.warn('Attempted to delete non-manager user', { managerId, role: manager.role, deletedById });
                throw new Error('User is not a manager');
            }

            await prisma.user.delete({
                where: { id: managerId }
            });

            await prisma.auditLog.create({
                data: {
                    userId: deletedById,
                    action: 'DELETE',
                    resource: 'users',
                    resourceId: managerId,
                    oldValues: manager
                }
            });

            logger.info('Manager deleted successfully', { managerId, deletedById, managerEmail: manager.email });
            return { success: true };
        } catch (error: any) {
            logger.error('Failed to delete manager', { managerId, deletedById, error: error.message });
            throw error;
        }
    }
}
