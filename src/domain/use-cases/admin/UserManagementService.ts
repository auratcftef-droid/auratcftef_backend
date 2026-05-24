import { prisma } from '@config/database';
import { UserRole, UserStatus } from '@prisma/client';
import { logger } from '@shared/utils/logger';
import { PasswordService } from '@shared/utils/password';
import { PresenceService } from '../PresenceService';

interface PaginationOptions {
    page: number;
    limit: number;
}

interface UserFilters {
    search?: string;
    role?: UserRole | UserRole[]; // Allow single role or array of roles to match AdminService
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

        console.log('🔍 UserManagementService.getAllUsers called:', { pagination, filters });

        try {
            const where: any = {};

        if (filters.search) {
            where.OR = [
                { firstName: { contains: filters.search, mode: 'insensitive' } },
                { lastName: { contains: filters.search, mode: 'insensitive' } },
                { email: { contains: filters.search, mode: 'insensitive' } }
            ];
        }

        if (filters.role && !Array.isArray(filters.role) && (filters.role as string) !== 'all') {
            // Handle single role
            const roleMap: { [key: string]: string } = {
                'USER': 'STUDENT',
                'STUDENT': 'STUDENT',
                'ADMIN': 'ADMIN',
                'JUNIOR_MANAGER': 'JUNIOR_MANAGER',
                'SENIOR_MANAGER': 'SENIOR_MANAGER'
            };
            const mappedRole = roleMap[filters.role] || filters.role;
            where.role = mappedRole;
        } else if (filters.role && Array.isArray(filters.role)) {
            // Handle multiple roles
            const roleMap: { [key: string]: string } = {
                'USER': 'STUDENT',
                'STUDENT': 'STUDENT',
                'ADMIN': 'ADMIN',
                'JUNIOR_MANAGER': 'JUNIOR_MANAGER',
                'SENIOR_MANAGER': 'SENIOR_MANAGER'
            };
            const mappedRoles = filters.role.map(role => roleMap[role] || role);
            where.role = { in: mappedRoles };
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
                    profileImage: true,
                    _count: {
                        select: {
                            courseEnrollments: true,
                            testAttempts: true,
                            createdCourses: true,
                            createdTests: true,
                            createdLiveSessions: true
                        }
                    }
                }
            }),
            prisma.user.count({ where })
        ]);

        console.log('🔍 Users query result:', { userCount: users.length, total });

        // Enhance users with PresenceService-based online status and admin metrics
        const presenceService = new PresenceService();
        const enhancedUsers = await Promise.all(
            users.map(async (user) => {
                // Check real-time online status using PresenceService
                const isOnline = await presenceService.isUserOnline(user.id);

                // Count completed test attempts for progress
                const completedTests = await prisma.testAttempt.count({
                    where: { userId: user.id, status: 'COMPLETED' }
                });

                // Compute progress: avg score of completed attempts, capped to 100
                let progress = 0;
                if (completedTests > 0) {
                    const scoreResult = await prisma.testAttempt.aggregate({
                        where: { userId: user.id, status: 'COMPLETED', score: { not: null } },
                        _avg: { score: true }
                    });
                    progress = Math.round(scoreResult._avg.score ?? 0);
                }
                
                // Get additional metrics for admins/managers
                let additionalMetrics = {};
                if (user.role === 'ADMIN' || user.role === 'SENIOR_MANAGER' || user.role === 'JUNIOR_MANAGER') {
                    const tcfTefCount = await prisma.simulation.count({
                        where: { userId: user.id }
                    });
                    const oneOnOneCount = await prisma.liveSession.count({
                        where: { createdById: user.id, isOneOnOne: true }
                    });
                    additionalMetrics = {
                        tcfTefSimulations: tcfTefCount,
                        oneOnOneSessions: oneOnOneCount
                    };
                }
                
                return {
                    ...user,
                    ...additionalMetrics,
                    isOnline,
                    completedTests,
                    progress
                };
            })
        );

        return {
            users: enhancedUsers,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit)
            }
        };
        } catch (error) {
            console.error('❌ UserManagementService.getAllUsers error:', error);
            throw error;
        }
    }

    /**
     * Get a single user by ID
     */
    static async getUserById(userId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: userId },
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
                    phone: true,
                    dateOfBirth: true,
                    country: true,
                    city: true,
                    bio: true
                }
            });

            if (!user) {
                throw new Error('User not found');
            }

            return user;
        } catch (error) {
            console.error('❌ UserManagementService.getUserById error:', error);
            throw error;
        }
    }

    /**
     * Get tutors with comprehensive statistics for admin table
     */
    static async getTutors(pagination: PaginationOptions, filters: UserFilters) {
        const { page, limit } = pagination;
        const skip = (page - 1) * limit;

        console.log('🔍 UserManagementService.getTutors called:', { pagination, filters });

        try {
            const where: any = {
                role: {
                    in: [UserRole.JUNIOR_MANAGER, UserRole.SENIOR_MANAGER]
                }
            };

            if (filters.search) {
                where.OR = [
                    { firstName: { contains: filters.search, mode: 'insensitive' } },
                    { lastName: { contains: filters.search, mode: 'insensitive' } },
                    { email: { contains: filters.search, mode: 'insensitive' } }
                ];
            }

            const [tutors, total] = await Promise.all([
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
                    }
                }),
                prisma.user.count({ where })
            ]);

            // Enhance with additional tutor statistics
            const presenceService = new PresenceService();
            const enhancedTutors = await Promise.all(
                tutors.map(async (tutor) => {
                    // Get one-on-one sessions count
                    const oneOnOneSessions = await prisma.liveSessionParticipant.count({
                        where: {
                            liveSession: {
                                createdById: tutor.id,
                                maxParticipants: 2 // One-on-one sessions
                            }
                        }
                    });

                    // Get marketplace completed requests (reviews proxy)
                    const completedRequests = await prisma.marketplaceRequest.count({
                        where: {
                            tutorId: tutor.id,
                            status: 'COMPLETED'
                        }
                    });

                    // Get TCF/TEF simulations created by this tutor
                    const tcfTefSimulations = await prisma.test.count({
                        where: {
                            createdById: tutor.id,
                            category: 'TCF_TEF',
                            status: 'PUBLISHED' // Only count published simulations
                        }
                    });

                    // Check real-time online status using PresenceService
                    const isOnline = await presenceService.isUserOnline(tutor.id);

                    return {
                        ...tutor,
                        oneOnOneSessions,
                        completedRequests,
                        tcfTefSimulations,
                        isOnline,
                        reputationScore: Math.min(5, 1 + (completedRequests * 0.1)) // Simple reputation calculation
                    };
                })
            );

            console.log('🔍 Tutors query result:', { tutorCount: enhancedTutors.length, total });

            return {
                tutors: enhancedTutors,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit)
                }
            };
        } catch (error) {
            console.error('❌ UserManagementService.getTutors error:', error);
            throw error;
        }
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

        // Enhance with additional tutor statistics
        const enhancedManagers = await Promise.all(
            managers.map(async (manager) => {
                // Get one-on-one sessions count
                const oneOnOneSessions = await prisma.liveSessionParticipant.count({
                    where: {
                        liveSession: {
                            createdById: manager.id,
                            maxParticipants: 2 // One-on-one sessions
                        }
                    }
                });

                // Get marketplace completed requests (reviews proxy)
                const completedRequests = await prisma.marketplaceRequest.count({
                    where: {
                        tutorId: manager.id,
                        status: 'COMPLETED'
                    }
                });

                return {
                    ...manager,
                    oneOnOneSessions,
                    completedRequests,
                    reputationScore: Math.min(5, 1 + (completedRequests * 0.1)) // Simple reputation calculation
                };
            })
        );

        return enhancedManagers;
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
