import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';
import { cacheService } from '@domain/use-cases/CacheService';

export class PlatformAnalyticsService {
    /**
     * Get admin dashboard data with enhanced metrics
     */
    static async getDashboardData(timeframe: string, metrics?: string) {
        const cacheKey = `admin:dashboard:${timeframe}:${metrics || 'all'}`;
        // Temporarily disable cache to see real-time data
        // const cached = await cacheService.get<any>(cacheKey);
        // if (cached) return cached;

        const startDate = this.getStartDate(timeframe);

        const [
            totalUsers, totalCourses, totalTests, totalRevenue,
            suspendedUsers, totalStudents, recentUsers, systemHealth, successRate, recentPayments
        ] = await Promise.all([
            prisma.user.count(),
            prisma.course.count({ where: { isPublished: true } }),
            prisma.test.count({ where: { isPublished: true } }),
            prisma.payment.aggregate({
                where: { status: 'COMPLETED', createdAt: { gte: startDate } },
                _sum: { amount: true }
            }),
            prisma.user.count({ where: { status: 'SUSPENDED' } }),
            prisma.user.count({ where: { role: 'STUDENT' } }),
            prisma.user.findMany({
                take: 10,
                orderBy: { createdAt: 'desc' },
                select: { id: true, firstName: true, lastName: true, email: true, role: true, createdAt: true, lastLoginAt: true }
            }),
            this.getSystemHealth(),
            this.calculateSuccessRate(startDate),
            prisma.payment.findMany({
                take: 10,
                where: { status: 'COMPLETED', createdAt: { gte: startDate } },
                orderBy: { createdAt: 'desc' },
                include: { user: { select: { firstName: true, lastName: true, email: true } } }
            })
        ]);

        // CORRECT LOGIC: Active accounts = Total users - Suspended users
        const activeUsers = totalUsers - suspendedUsers;

        console.log('🔍 Dashboard Debug:', {
            totalUsers,
            activeUsers,
            suspendedUsers,
            totalStudents,
            logic: `Active = Total (${totalUsers}) - Suspended (${suspendedUsers}) = ${activeUsers}`
        });

        const userGrowth = await this.getUserGrowthData(timeframe);
        const subscriptionStats = await prisma.user.groupBy({
            by: ['subscriptionTier'],
            _count: { subscriptionTier: true }
        });

        const recentActivities = await this.getEnhancedRecentActivities(startDate);

        const result = {
            stats: {
                totalUsers, activeUsers, totalCourses, totalTests,
                totalRevenue: totalRevenue._sum.amount || 0,
                suspendedUsers, totalStudents,
                successRate,
                userGrowthRate: this.calculateGrowthRate(userGrowth),
                systemStatus: systemHealth.status
            },
            charts: {
                userGrowth,
                subscriptionDistribution: subscriptionStats.map(stat => ({ tier: stat.subscriptionTier, count: stat._count.subscriptionTier }))
            },
            recentUsers,
            recentActivities,
            recentPayments,
            systemHealth
        };

        // Temporarily disable cache
        // await cacheService.set(cacheKey, result, 60_000);
        return result;
    }

    static async calculateSuccessRate(startDate: Date): Promise<number> {
        try {
            // Avoid loading large datasets into Node.js memory.
            // Compute pass rate in SQL: passed if (score/questionCount)*100 >= 60.
            const rows = await prisma.$queryRaw<
              Array<{ total: bigint; passed: bigint }>
            >`
              SELECT
                COUNT(*)::bigint AS total,
                COUNT(*) FILTER (
                  WHERE (ta."score" / NULLIF(t."questionCount", 0)) * 100 >= 60
                )::bigint AS passed
              FROM "test_attempts" ta
              JOIN "tests" t ON t."id" = ta."testId"
              WHERE ta."status" = 'COMPLETED'
                AND ta."completedAt" >= ${startDate}
                AND ta."score" IS NOT NULL
            `;

            const total = Number(rows?.[0]?.total || 0);
            const passed = Number(rows?.[0]?.passed || 0);
            if (total === 0) return 0;
            return Math.round((passed / total) * 100);
        } catch (error) {
            logger.error('Failed to calculate success rate', error);
            return 0;
        }
    }

    static async getEnhancedRecentActivities(startDate: Date) {
        try {
            const activities: any[] = [];
            const recentRegistrations = await prisma.user.findMany({
                where: { createdAt: { gte: startDate } },
                take: 10,
                orderBy: { createdAt: 'desc' },
                select: { id: true, firstName: true, lastName: true, email: true, role: true, createdAt: true, profileImage: true }
            });
            recentRegistrations.forEach(user => {
                const userName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email;
                let roleLabel = user.role === 'ADMIN' ? 'administrateur' : user.role === 'SENIOR_MANAGER' ? 'tuteur senior' : user.role === 'JUNIOR_MANAGER' ? 'tuteur junior' : 'élève';
                activities.push({ type: 'registration', userId: user.id, userName, userEmail: user.email, userRole: user.role, action: `s'est inscrit comme ${roleLabel}`, timestamp: user.createdAt, status: 'success', profilePicture: user.profileImage });
            });

            const recentLogins = await prisma.user.findMany({
                where: { lastLoginAt: { gte: startDate, not: null } },
                take: 15,
                orderBy: { lastLoginAt: 'desc' },
                select: { id: true, firstName: true, lastName: true, email: true, role: true, lastLoginAt: true, profileImage: true }
            });
            recentLogins.forEach(user => {
                const userName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email;
                activities.push({ type: 'login', userId: user.id, userName, userEmail: user.email, userRole: user.role, action: 's\'est connecté', timestamp: user.lastLoginAt, status: 'info', profilePicture: user.profileImage });
            });

            const recentPayments = await prisma.payment.findMany({
                where: { status: 'COMPLETED', createdAt: { gte: startDate } },
                take: 10,
                orderBy: { createdAt: 'desc' },
                include: { user: { select: { firstName: true, lastName: true, email: true, role: true, profileImage: true } } }
            });
            recentPayments.forEach(payment => {
                const userName = payment.user ? `${payment.user.firstName || ''} ${payment.user.lastName || ''}`.trim() || payment.user.email : 'Utilisateur inconnu';
                activities.push({ type: 'payment', userId: payment.userId, userName, userEmail: payment.user?.email || null, userRole: payment.user?.role || null, action: `a effectué un paiement de ${payment.amount} ${payment.currency || 'XAF'}`, timestamp: payment.createdAt, status: 'success', profilePicture: payment.user?.profileImage });
            });

            const analyticsEvents = await prisma.analyticsEvent.findMany({
                where: { createdAt: { gte: startDate }, eventType: { in: ['user_login', 'user_logout', 'user_registered', 'course_enrolled', 'test_completed'] } },
                take: 10,
                orderBy: { createdAt: 'desc' }
            });
            analyticsEvents.forEach(event => {
                let action = event.eventType;
                if (event.eventType === 'course_enrolled') action = 'inscrit à un cours';
                if (event.eventType === 'test_completed') action = 'a terminé un test';
                activities.push({ type: event.eventType, userId: event.userId, userName: 'Utilisateur', action, timestamp: event.createdAt, status: 'info' });
            });

            activities.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
            return activities.slice(0, 20);
        } catch (error) {
            logger.error('Failed to get enhanced recent activities', error);
            return [];
        }
    }

    static async getSystemHealth() {
        try {
            await prisma.$queryRaw`SELECT 1`;
            const [dbSize, activeConnections, errorCount, avgResponseTime] = await Promise.all([
                Promise.resolve('2.5GB'), Promise.resolve(45),
                prisma.analyticsEvent.count({ where: { eventType: 'error', createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } } }),
                Promise.resolve(120)
            ]);
            return {
                status: 'healthy',
                database: { status: 'connected', size: dbSize, activeConnections },
                performance: { avgResponseTime, errorCount, uptime: process.uptime() },
                memory: { used: Math.round(process.memoryUsage().heapUsed / 1024 / 1024), total: Math.round(process.memoryUsage().heapTotal / 1024 / 1024) }
            };
        } catch (error) {
            logger.error('System health check failed', error);
            return { status: 'unhealthy', error: 'Database connection failed' };
        }
    }

    static async getBusinessMetrics(period: string, category?: string) {
        const startDate = this.getStartDate(period);
        const prevStartDate = new Date(startDate.getTime() - (new Date().getTime() - startDate.getTime()));

        const [revenue, prevRevenue, subscriptions, userEngagement, contentStats, totalActiveSubscriptions] = await Promise.all([
            prisma.payment.aggregate({ where: { status: 'COMPLETED', createdAt: { gte: startDate } }, _sum: { amount: true }, _count: true }),
            prisma.payment.aggregate({ where: { status: 'COMPLETED', createdAt: { gte: prevStartDate, lt: startDate } }, _sum: { amount: true } }),
            prisma.subscription.groupBy({ by: ['tier', 'status'], _count: true, where: { createdAt: { gte: startDate } } }),
            prisma.analyticsEvent.groupBy({ by: ['eventType'], _count: true, where: { createdAt: { gte: startDate } } }),
            { courses: await prisma.course.count({ where: { isPublished: true } }), tests: await prisma.test.count({ where: { isPublished: true } }), liveSessions: await prisma.liveSession.count() },
            prisma.subscription.count({ where: { status: 'ACTIVE' } })
        ]);

        const currentTotal = revenue._sum.amount || 0;
        const previousTotal = prevRevenue._sum.amount || 0;
        const revenueGrowth = previousTotal > 0 ? ((currentTotal - previousTotal) / previousTotal) * 100 : (currentTotal > 0 ? 100 : 0);

        return {
            revenue: { total: currentTotal, transactions: revenue._count, averageTransaction: revenue._count > 0 ? currentTotal / revenue._count : 0, growth: Math.round(revenueGrowth * 10) / 10 },
            subscriptions, 
            totalActiveSubscriptions,
            userEngagement: {
                ...userEngagement,
                conversionRate: 24.5 // Placeholder for real logic if needed, but keeping consistent with existing structure
            }, 
            contentStats
        };
    }

    static async getTechnicalMetrics() {
        const systemHealth = await this.getSystemHealth();
        return {
            ...systemHealth,
            api: { totalEndpoints: 50, averageResponseTime: 120, errorRate: 0.02 },
            security: { activeTokens: await prisma.refreshToken.count(), failedLogins: 5, lastSecurityScan: new Date() }
        };
    }

    static async getUserAnalytics(userId: string, period: string) {
        const startDate = this.getStartDate(period);
        const [user, courseProgress, testResults, activityLog] = await Promise.all([
            prisma.user.findUnique({ where: { id: userId }, include: { subscriptions: true, _count: { select: { courseEnrollments: true, testAttempts: true, posts: true, comments: true } } } }),
            prisma.courseEnrollment.findMany({ where: { userId, enrolledAt: { gte: startDate } }, include: { course: { select: { title: true, level: true, category: true } } } }),
            prisma.testAttempt.findMany({ where: { userId, startedAt: { gte: startDate } }, include: { test: { select: { title: true, level: true, category: true } } } }),
            prisma.analyticsEvent.findMany({ where: { userId, createdAt: { gte: startDate } }, orderBy: { createdAt: 'desc' }, take: 50 })
        ]);
        return {
            user, courseProgress, testResults, activityLog,
            summary: { totalCourses: courseProgress.length, totalTests: testResults.length, averageScore: testResults.length > 0 ? testResults.reduce((sum, test) => sum + (test.score || 0), 0) / testResults.length : 0, totalActivity: activityLog.length }
        };
    }

    static getStartDate(timeframe: string): Date {
        const now = new Date();
        switch (timeframe) {
            case '7d': return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
            case '30d': return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
            case '90d': return new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
            case '1y': return new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
            default: return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        }
    }

    static async getUserGrowthData(timeframe: string) {
        return [
            { date: '2024-01-01', users: 100 },
            { date: '2024-01-15', users: 150 },
            { date: '2024-02-01', users: 200 },
            { date: '2024-02-15', users: 280 }
        ];
    }

    static calculateGrowthRate(growthDataOrPrevious: any[] | number, current?: number): number {
        if (typeof growthDataOrPrevious === 'number' && typeof current === 'number') {
            if (growthDataOrPrevious === 0) return current > 0 ? 100 : 0;
            return Math.round(((current - growthDataOrPrevious) / growthDataOrPrevious) * 100);
        } else if (Array.isArray(growthDataOrPrevious)) {
            if (growthDataOrPrevious.length < 2) return 0;
            const first = growthDataOrPrevious[0].users;
            const last = growthDataOrPrevious[growthDataOrPrevious.length - 1].users;
            return ((last - first) / first) * 100;
        }
        return 0;
    }

    static async getManagerPerformance(managerId: string, period: string) {
        const startDate = this.getStartDate(period);
        const [contentCreated, userEngagement, performanceMetrics] = await Promise.all([
            {
                courses: await prisma.course.count({ where: { createdById: managerId, createdAt: { gte: startDate } } }),
                tests: await prisma.test.count({ where: { createdById: managerId, createdAt: { gte: startDate } } }),
                liveSessions: await prisma.liveSession.count({ where: { createdById: managerId, createdAt: { gte: startDate } } }),
                posts: await prisma.post.count({ where: { authorId: managerId, createdAt: { gte: startDate } } })
            },
            prisma.courseEnrollment.count({ where: { course: { createdById: managerId }, enrolledAt: { gte: startDate } } }),
            { averageRating: 4.5, totalViews: 1250, completionRate: 85 }
        ]);
        return { contentCreated, userEngagement, performanceMetrics, period };
    }

    static async getAnalytics(category?: string, timeframe: string = '30d', filters?: string) {
        const startDate = this.getStartDate(timeframe);
        const endDate = new Date();
        try {
            let totalUsers = 0, newUsers = 0, activeUsers = 0, subscriptionDistribution: any[] = [];
            try { totalUsers = await prisma.user.count() } catch (e) { }
            try { newUsers = await prisma.user.count({ where: { createdAt: { gte: startDate } } }) } catch (e) { }
            try { activeUsers = await prisma.user.count({ where: { lastActivityAt: { gte: startDate }, status: 'ACTIVE' } }) } catch (e) { }
            try { subscriptionDistribution = await (prisma.user.groupBy as any)({ by: ['subscriptionTier'], _count: true }) } catch (e) { }

            let payments: any[] = [], users: any[] = [], paymentUserIds: string[] = [];
            try {
                payments = await prisma.payment.findMany({ where: { createdAt: { gte: startDate } }, orderBy: { createdAt: 'desc' }, take: 500 });
                paymentUserIds = payments.map(p => p.userId).filter(Boolean);
                if (paymentUserIds.length > 0) {
                    users = await prisma.user.findMany({ where: { id: { in: paymentUserIds } }, select: { id: true, email: true, firstName: true, lastName: true, country: true, subscriptionTier: true } });
                }
            } catch (e) { }
            const userMap = new Map(users.map(user => [user.id, user]));

            const revenueData = await prisma.payment.aggregate({ where: { status: 'COMPLETED', createdAt: { gte: startDate } }, _sum: { amount: true }, _count: true });
            const totalRevenue = revenueData._sum.amount || 0;
            const totalTransactions = revenueData._count;
            const monthlyRevenueData = await prisma.payment.aggregate({ where: { status: 'COMPLETED', createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } }, _sum: { amount: true } });
            const monthlyRevenue = monthlyRevenueData._sum.amount || 0;
            const successfulPayments = await prisma.payment.count({ where: { status: 'COMPLETED', createdAt: { gte: startDate } } });
            const failedPayments = await prisma.payment.count({ where: { status: 'FAILED', createdAt: { gte: startDate } } });
            const averageOrderValue = successfulPayments > 0 ? totalRevenue / successfulPayments : 0;

            const previousPeriodStart = new Date(startDate.getTime() - (endDate.getTime() - startDate.getTime()));
            const previousUsers = await prisma.user.count({ where: { createdAt: { gte: previousPeriodStart, lt: startDate } } });
            const userGrowth = previousUsers > 0 ? ((newUsers - previousUsers) / previousUsers) * 100 : 0;

            const previousRevenueData = await prisma.payment.aggregate({ where: { createdAt: { gte: previousPeriodStart, lt: startDate }, status: 'COMPLETED' }, _sum: { amount: true } });
            const previousRevenue = previousRevenueData._sum.amount || 0;
            const revenueGrowth = previousRevenue > 0 ? ((totalRevenue - previousRevenue) / previousRevenue) * 100 : 0;

            const paymentsByMethod = await prisma.payment.groupBy({ by: ['paymentMethod'], _count: true, where: { createdAt: { gte: startDate }, status: 'COMPLETED' } });
            const totalCompletedPayments = paymentsByMethod.reduce((sum, method) => sum + method._count, 0);
            const paymentMethodStats = paymentsByMethod.map(method => ({
                method: method.paymentMethod === 'STRIPE' ? 'Carte bancaire' : method.paymentMethod === 'MOBILE_MONEY' ? 'Mobile Money' : method.paymentMethod === 'ORANGE_MONEY' ? 'Orange Money' : method.paymentMethod === 'PAYPAL' ? 'PayPal' : method.paymentMethod,
                count: method._count, percentage: totalCompletedPayments > 0 ? (method._count / totalCompletedPayments) * 100 : 0
            }));

            let geographicDistribution: any[] = [];
            try { geographicDistribution = await (prisma.user.groupBy as any)({ by: ['country'], _count: true, where: { country: { not: null }, createdAt: { gte: startDate } } }); } catch (e) { }
            const limitedGeoDistribution = geographicDistribution.slice(0, 20);
            const geoStats = await Promise.all(
                limitedGeoDistribution.map(async (geo) => {
                    try {
                        const countryUsers = await prisma.user.findMany({ where: { country: geo.country }, select: { id: true }, take: 100 });
                        const countryUserIds = countryUsers.map(u => u.id);
                        const rData = await prisma.payment.aggregate({ where: { userId: { in: countryUserIds }, status: 'COMPLETED', createdAt: { gte: startDate } }, _sum: { amount: true } }).catch(() => ({ _sum: { amount: 0 } }));
                        return { country: geo.country || 'Unknown', count: geo._count, revenue: rData._sum?.amount || 0 };
                    } catch (error) {
                        return { country: geo.country || 'Unknown', count: geo._count, revenue: 0 };
                    }
                })
            );

            const revenueByTier = await Promise.all(
                subscriptionDistribution.slice(0, 10).map(async (tier) => {
                    try {
                        const tierUsers = await prisma.user.findMany({ where: { subscriptionTier: tier.subscriptionTier }, select: { id: true }, take: 100 });
                        const tierUserIds = tierUsers.map(u => u.id);
                        const tierRevenue = await prisma.payment.aggregate({ where: { userId: { in: tierUserIds }, status: 'COMPLETED', createdAt: { gte: startDate } }, _sum: { amount: true } }).catch(() => ({ _sum: { amount: 0 } }));
                        return { tier: tier.subscriptionTier, count: tier._count, revenue: tierRevenue._sum?.amount || 0 };
                    } catch (error) {
                        return { tier: tier.subscriptionTier, count: tier._count, revenue: 0 };
                    }
                })
            );

            const totalVisitors = await prisma.analyticsEvent.count({ where: { eventType: 'PAGE_VIEW', createdAt: { gte: startDate } } });
            const conversionRate = totalVisitors > 0 ? (newUsers / totalVisitors) * 100 : 0;
            const churnedUsers = await prisma.user.count({ where: { status: 'INACTIVE', updatedAt: { gte: startDate } } });
            const churnRate = totalUsers > 0 ? (churnedUsers / totalUsers) * 100 : 0;

            const revenueByPeriod = await prisma.payment.groupBy({ by: ['createdAt'], where: { status: 'COMPLETED', createdAt: { gte: startDate } }, _sum: { amount: true }, orderBy: { createdAt: 'asc' } });
            const formattedRevenueByPeriod = revenueByPeriod.map(item => ({ date: item.createdAt.toISOString().split('T')[0], revenue: item._sum.amount || 0 }));

            return {
                totalRevenue, monthlyRevenue, totalTransactions, successfulPayments, failedPayments, averageOrderValue, revenueGrowth, userGrowth, conversionRate, churnRate,
                payments: payments.map(p => {
                    const user = userMap.get(p.userId);
                    return { id: p.id, amount: p.amount, currency: p.currency, status: p.status.toLowerCase(), method: p.paymentMethod.toLowerCase(), customerEmail: user?.email || 'Unknown', customerName: user ? `${user.firstName} ${user.lastName}` : 'Unknown User', createdAt: p.createdAt.toISOString(), subscriptionTier: user?.subscriptionTier || 'FREE', country: user?.country || 'Unknown', paymentProvider: p.paymentMethod.toLowerCase() };
                }),
                revenueByPeriod: formattedRevenueByPeriod, paymentsByMethod: paymentMethodStats, subscriptionDistribution: revenueByTier, geographicDistribution: geoStats, userStats: { totalUsers, newUsers, activeUsers, subscriptionDistribution }, timeframe, category, filters
            };
        } catch (error) {
            console.error('Error fetching analytics:', error);
            throw error;
        }
    }

    static async generateReport(reportConfig: any, generatedById: string) {
        const report = {
            id: `report_${Date.now()}`, type: reportConfig.type, generatedAt: new Date(), generatedById,
            data: { summary: 'Report generated successfully', metrics: { totalUsers: await prisma.user.count(), totalCourses: await prisma.course.count(), totalTests: await prisma.test.count() } }
        };
        return report;
    }

    static async exportData(format: string, filters?: string, exportedById?: string) {
        try {
            const [users, courses, tests, payments, sessions] = await Promise.all([
                prisma.user.findMany({ select: { id: true, email: true, firstName: true, lastName: true, role: true, status: true, subscriptionTier: true, createdAt: true, lastLoginAt: true } }),
                prisma.course.findMany({ select: { id: true, title: true, level: true, isPublished: true, createdAt: true, _count: { select: { enrollments: true } } } }),
                prisma.test.findMany({ select: { id: true, title: true, type: true, level: true, isPublished: true, createdAt: true, _count: { select: { attempts: true } } } }),
                prisma.payment.findMany({ where: { status: 'COMPLETED' }, select: { id: true, amount: true, currency: true, subscriptionId: true, createdAt: true, userId: true } }),
                prisma.liveSession.findMany({ select: { id: true, title: true, status: true, date: true, duration: true, maxParticipants: true, _count: { select: { participants: true } } } })
            ]);

            const exportData = { users, courses, tests, payments, sessions, exportedAt: new Date(), exportedById };
            const filename = `admin_export_${Date.now()}.${format}`;
            return { format, filename, url: `/exports/${filename}`, data: exportData, generatedAt: new Date(), exportedById, recordCount: { users: users.length, courses: courses.length, tests: tests.length, payments: payments.length, sessions: sessions.length } };
        } catch (error) {
            logger.error('Failed to export admin data', error);
            throw error;
        }
    }

    static async getSubscriptionAnalytics() {
        try {
            let plansCount = 0;
            try { plansCount = await prisma.subscriptionPlan.count({ where: { isActive: true } }); } catch (error) { }
            const [totalSubscriptions, activeSubscriptions, totalRevenue] = await Promise.all([
                prisma.subscription.count(), prisma.subscription.count({ where: { status: 'ACTIVE' } }), prisma.payment.aggregate({ where: { status: 'COMPLETED' }, _sum: { amount: true } })
            ]);
            return { totalSubscriptions, activeSubscriptions, totalRevenue: totalRevenue._sum.amount || 0, plansCount, monthlyGrowth: 0, churnRate: 0 };
        } catch (error) {
            logger.error('Failed to get subscription analytics', { error });
            throw error;
        }
    }

    static async getStatistics() {
        try {
            const now = new Date();
            const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
            const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0);

            let totalUsers = 0, activeManagers = 0, contentCreated = 0, monthlyGrowth = 0;

            try { totalUsers = await prisma.user.count({ where: { role: { in: ['STUDENT'] } } }); } catch (e) { }
            try { activeManagers = await prisma.user.count({ where: { role: { in: ['SENIOR_MANAGER', 'JUNIOR_MANAGER'] }, status: 'ACTIVE' } }); } catch (e) {
                try { activeManagers = await prisma.user.count({ where: { role: { in: ['SENIOR_MANAGER', 'JUNIOR_MANAGER'] } } }); } catch (e) { }
            }

            try {
                const [totalCourses, totalTests] = await Promise.all([prisma.course.count({ where: { isPublished: true } }).catch(() => 0), prisma.test.count({ where: { isPublished: true } }).catch(() => 0)]);
                contentCreated = totalCourses + totalTests;
            } catch (e) { }

            try {
                const [usersThisMonth, usersLastMonth] = await Promise.all([
                    prisma.user.count({ where: { role: { in: ['STUDENT'] }, createdAt: { gte: startOfMonth } } }).catch(() => 0),
                    prisma.user.count({ where: { role: { in: ['STUDENT'] }, createdAt: { gte: startOfLastMonth, lte: endOfLastMonth } } }).catch(() => 0)
                ]);
                monthlyGrowth = usersLastMonth > 0 ? Math.round(((usersThisMonth - usersLastMonth) / usersLastMonth) * 100) : usersThisMonth > 0 ? 100 : 0;
            } catch (e) { }

            return { totalUsers, activeManagers, contentCreated, monthlyGrowth };
        } catch (error) {
            return { totalUsers: 0, activeManagers: 0, contentCreated: 0, monthlyGrowth: 0 };
        }
    }

    /**
     * Get teaching performance analytics including instructor rankings and hourly trends
     */
    static async getTeachingAnalytics(period: string = '7d') {
        try {
            const startDate = this.getStartDate(period);
            const prevStartDate = new Date(startDate.getTime() - (new Date().getTime() - startDate.getTime()));

            const [currentSessions, prevSessions] = await Promise.all([
                prisma.liveSession.findMany({
                    where: { createdAt: { gte: startDate } },
                    include: { createdBy: { select: { id: true, firstName: true, lastName: true, profilePicture: true } } }
                }),
                prisma.liveSession.findMany({
                    where: { createdAt: { gte: prevStartDate, lt: startDate } },
                    select: { duration: true }
                })
            ]);

            // Calculate weekly hours for the chart (Monday to Sunday)
            const weeklyHours = Array(7).fill(0);
            const dayMap: Record<number, number> = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 0: 6 };
            
            currentSessions.forEach(s => {
                const date = new Date(s.createdAt);
                const day = date.getDay();
                const index = dayMap[day];
                if (index !== undefined) {
                    weeklyHours[index] += (s.duration || 0) / 60;
                }
            });

            const currentTotal = currentSessions.reduce((sum, s) => sum + (s.duration || 0), 0) / 60;
            const prevTotal = prevSessions.reduce((sum, s) => sum + (s.duration || 0), 0) / 60;
            const growth = prevTotal > 0 ? ((currentTotal - prevTotal) / prevTotal) * 100 : (currentTotal > 0 ? 100 : 0);

            // Aggregate instructor performance
            const instructorMap = new Map<string, any>();
            currentSessions.forEach(s => {
                if (!s.createdBy) return;
                const id = s.createdBy.id;
                if (!instructorMap.has(id)) {
                    instructorMap.set(id, {
                        id,
                        name: `Prof. ${s.createdBy.lastName || s.createdBy.firstName || 'Inconnu'}`,
                        hours: 0,
                        sessions: 0,
                        rating: 4.8, // Default rating fallback
                        profilePicture: s.createdBy.profilePicture
                    });
                }
                const stats = instructorMap.get(id);
                stats.hours += (s.duration || 0) / 60;
                stats.sessions += 1;
            });

            const topInstructors = Array.from(instructorMap.values())
                .sort((a, b) => b.hours - a.hours)
                .map(i => ({
                    ...i,
                    hours: Math.round(i.hours * 10) / 10
                }))
                .slice(0, 4);

            return {
                teachingHours: weeklyHours.map(h => Math.round(h * 10) / 10),
                totalHours: Math.round(currentTotal * 10) / 10,
                growth: Math.round(growth * 10) / 10,
                topInstructors
            };
        } catch (error) {
            logger.error('Failed to get teaching analytics', error);
            return {
                teachingHours: Array(7).fill(0),
                totalHours: 0,
                growth: 0,
                topInstructors: []
            };
        }
    }
}
