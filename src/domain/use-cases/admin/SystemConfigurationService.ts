import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';

export class SystemConfigurationService {
    /**
     * Get review requests for admin/senior managers
     */
    static async getReviewRequests(userId: string, userRole: string) {
        try {
            // TODO: reviewRequest model does not exist in schema - implement or remove
            return [];
        } catch (error) {
            logger.error('Failed to get review requests', error);
            throw error;
        }
    }

    /**
     * Handle review request action
     */
    static async handleReviewRequest(requestId: string, action: string, data: { tutorId: string; response?: string; humanFeedback?: string; humanScore?: number }) {
        try {
            const { tutorId, response, humanFeedback, humanScore } = data;
            const updatedRequest: any = null;

            if (action === 'complete' && updatedRequest?.feedback) {
                await prisma.aIFeedback.update({
                    where: { id: updatedRequest.feedbackId! },
                    data: {
                        status: 'HUMAN_COMPLETED',
                        humanReviewerId: tutorId,
                        humanFeedback: humanFeedback,
                        humanScore: humanScore,
                        humanReviewDate: new Date()
                    }
                });
            }

            return updatedRequest;
        } catch (error) {
            logger.error('Failed to handle review request', error);
            throw error;
        }
    }

    /**
     * Create subscription plan
     */
    static async createSubscriptionPlan(planData: any) {
        try {
            const plan = await prisma.subscriptionPlan.create({
                data: {
                    name: planData.name,
                    nameEn: planData.nameEn,
                    description: planData.description,
                    descriptionEn: planData.descriptionEn,
                    tier: planData.tier,
                    price: planData.price,
                    currency: planData.currency || 'FCFA',
                    billingCycle: planData.billingCycle || 'monthly',
                    features: planData.features || [],
                    maxSimulations: planData.maxSimulations,
                    maxVoiceSims: planData.maxVoiceSims,
                    maxImmSims: planData.maxImmSims,
                    maxTcfTefSims: planData.maxTcfTefSims,
                    maxLiveSessions: planData.maxLiveSessions,
                    maxCourses: planData.maxCourses,
                    maxTests: planData.maxTests,
                    isActive: planData.isActive !== undefined ? planData.isActive : true,
                    isPopular: planData.isPopular || false,
                    sortOrder: planData.sortOrder || 0,
                    stripePriceId: planData.stripePriceId
                }
            });
            return plan;
        } catch (error) {
            logger.error('Failed to create subscription plan', { planData, error });
            throw error;
        }
    }

    /**
     * Get all subscription plans
     */
    static async getSubscriptionPlans() {
        try {
            const plans = await prisma.subscriptionPlan.findMany({
                orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }]
            });
            if (plans && plans.length > 0) return plans;

            const { SubscriptionService } = await import('../SubscriptionService');
            return await SubscriptionService.getSubscriptionPlans();
        } catch (error) {
            logger.error('Failed to get subscription plans', { error });
            const { SubscriptionService } = await import('../SubscriptionService');
            return await SubscriptionService.getSubscriptionPlans();
        }
    }

    /**
     * Get subscription plan by ID
     */
    static async getSubscriptionPlanById(id: string) {
        try {
            const plan = await prisma.subscriptionPlan.findUnique({ where: { id } });
            if (!plan) throw new Error('Subscription plan not found');
            return plan;
        } catch (error) {
            logger.error('Failed to get subscription plan by ID', { id, error });
            throw error;
        }
    }

    /**
     * Update subscription plan
     */
    static async updateSubscriptionPlan(id: string, updateData: any) {
        try {
            const dataToUpdate: any = { updatedAt: new Date() };

            if (updateData.name !== undefined) dataToUpdate.name = updateData.name;
            if (updateData.nameEn !== undefined) dataToUpdate.nameEn = updateData.nameEn;
            if (updateData.description !== undefined) dataToUpdate.description = updateData.description;
            if (updateData.descriptionEn !== undefined) dataToUpdate.descriptionEn = updateData.descriptionEn;
            if (updateData.tier !== undefined) dataToUpdate.tier = updateData.tier;
            if (updateData.price !== undefined) dataToUpdate.price = updateData.price;
            if (updateData.currency !== undefined) dataToUpdate.currency = updateData.currency;
            if (updateData.billingCycle !== undefined) dataToUpdate.billingCycle = updateData.billingCycle;
            if (updateData.features !== undefined) dataToUpdate.features = updateData.features;
            if (updateData.isActive !== undefined) dataToUpdate.isActive = updateData.isActive;
            if (updateData.isPopular !== undefined) dataToUpdate.isPopular = updateData.isPopular;
            if (updateData.sortOrder !== undefined) dataToUpdate.sortOrder = updateData.sortOrder;
            if (updateData.stripePriceId !== undefined) dataToUpdate.stripePriceId = updateData.stripePriceId;

            if (updateData.maxSimulations !== undefined) {
                if (updateData.maxSimulations === null || updateData.maxSimulations === '') {
                    dataToUpdate.maxSimulations = null;
                } else {
                    const numValue = typeof updateData.maxSimulations === 'string' ? parseInt(updateData.maxSimulations) : updateData.maxSimulations;
                    dataToUpdate.maxSimulations = isNaN(numValue) ? null : numValue;
                }
            }

            if (updateData.maxVoiceSims !== undefined) {
                if (updateData.maxVoiceSims === null || updateData.maxVoiceSims === '') {
                    dataToUpdate.maxVoiceSims = null;
                } else {
                    const numValue = typeof updateData.maxVoiceSims === 'string' ? parseInt(updateData.maxVoiceSims) : updateData.maxVoiceSims;
                    dataToUpdate.maxVoiceSims = isNaN(numValue) ? null : numValue;
                }
            }

            if (updateData.maxImmSims !== undefined) {
                if (updateData.maxImmSims === null || updateData.maxImmSims === '') {
                    dataToUpdate.maxImmSims = null;
                } else {
                    const numValue = typeof updateData.maxImmSims === 'string' ? parseInt(updateData.maxImmSims) : updateData.maxImmSims;
                    dataToUpdate.maxImmSims = isNaN(numValue) ? null : numValue;
                }
            }

            if (updateData.maxTcfTefSims !== undefined) {
                if (updateData.maxTcfTefSims === null || updateData.maxTcfTefSims === '') {
                    dataToUpdate.maxTcfTefSims = null;
                } else {
                    const numValue = typeof updateData.maxTcfTefSims === 'string' ? parseInt(updateData.maxTcfTefSims) : updateData.maxTcfTefSims;
                    dataToUpdate.maxTcfTefSims = isNaN(numValue) ? null : numValue;
                }
            }

            if (updateData.maxLiveSessions !== undefined) {
                if (updateData.maxLiveSessions === null || updateData.maxLiveSessions === '') {
                    dataToUpdate.maxLiveSessions = null;
                } else {
                    const numValue = typeof updateData.maxLiveSessions === 'string' ? parseInt(updateData.maxLiveSessions) : updateData.maxLiveSessions;
                    dataToUpdate.maxLiveSessions = isNaN(numValue) ? null : numValue;
                }
            }

            if (updateData.maxCourses !== undefined) {
                if (updateData.maxCourses === null || updateData.maxCourses === '') {
                    dataToUpdate.maxCourses = null;
                } else {
                    const numValue = typeof updateData.maxCourses === 'string' ? parseInt(updateData.maxCourses) : updateData.maxCourses;
                    dataToUpdate.maxCourses = isNaN(numValue) ? null : numValue;
                }
            }

            if (updateData.maxTests !== undefined) {
                if (updateData.maxTests === null || updateData.maxTests === '') {
                    dataToUpdate.maxTests = null;
                } else {
                    const numValue = typeof updateData.maxTests === 'string' ? parseInt(updateData.maxTests) : updateData.maxTests;
                    dataToUpdate.maxTests = isNaN(numValue) ? null : numValue;
                }
            }

            if (updateData.featuresEn !== undefined) dataToUpdate.featuresEn = updateData.featuresEn;

            const existingPlan = await prisma.subscriptionPlan.findUnique({ where: { id } });
            if (!existingPlan) throw new Error(`Subscription plan with id "${id}" not found`);

            const plan = await prisma.subscriptionPlan.update({ where: { id }, data: dataToUpdate });
            return plan;
        } catch (error: any) {
            logger.error('Failed to update subscription plan', { id, updateData, error: error?.message });
            throw error;
        }
    }

    /**
     * Delete subscription plan
     */
    static async deleteSubscriptionPlan(id: string) {
        try {
            await prisma.subscriptionPlan.delete({ where: { id } });
        } catch (error) {
            logger.error('Failed to delete subscription plan', { id, error });
            throw error;
        }
    }

    /**
     * Get all audio simulations with filtering
     */
    static async getAudioSimulations(filters: any) {
        try {
            const { page, limit, status, level, search } = filters;
            const skip = (page - 1) * limit;

            const where: any = {};
            if (status) where.status = status;
            if (level) where.level = level;
            if (search) {
                where.OR = [
                    { title: { contains: search, mode: 'insensitive' } },
                    { description: { contains: search, mode: 'insensitive' } }
                ];
            }

            const [simulations, total] = await Promise.all([
                prisma.voiceSimulation.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
                prisma.voiceSimulation.count({ where })
            ]);

            return { simulations, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
        } catch (error) {
            logger.error('Failed to get audio simulations', { error });
            throw error;
        }
    }

    /**
     * Get specific audio simulation details
     */
    static async getAudioSimulation(id: string) {
        try {
            const simulation = await prisma.voiceSimulation.findUnique({ where: { id } });
            if (!simulation) throw new Error('Audio simulation not found');
            return simulation;
        } catch (error) {
            logger.error('Failed to get audio simulation', { error });
            throw error;
        }
    }

    /**
     * Create new audio simulation template
     */
    static async createAudioSimulation(data: any) {
        try {
            if (!data.title || data.title.trim().length < 3) throw new Error('Title is required and must be at least 3 characters');
            if (!data.description || data.description.trim().length < 3) throw new Error('Description is required and must be at least 3 characters');
            if (!data.subscription || !Array.isArray(data.subscription) || data.subscription.length === 0) throw new Error('At least one subscription tier must be selected');

            const userId = data.userId || 'system';

            if (data.extractedQuestions && Array.isArray(data.extractedQuestions) && data.extractedQuestions.length > 0) {
                try {
                    const formattedQuestions = data.extractedQuestions.map((q: any, index: number) => ({
                        id: `q_${Date.now()}_${index}`,
                        question: typeof q === 'string' ? q : (q.question || q.text || q),
                        type: typeof q === 'string' ? 'open' : (q.type || 'open'),
                        category: typeof q === 'string' ? 'GENERAL' : (q.category || 'GENERAL'),
                        level: typeof q === 'string' ? 'B1' : (q.level || 'B1'),
                        keywords: typeof q === 'string' ? [] : (q.keywords || []),
                        difficulty: typeof q === 'string' ? 5 : (q.difficulty || 5)
                    }));

                    if (formattedQuestions.length > 0) {
                        await prisma.questionBank.create({
                            data: {
                                managerId: userId,
                                title: data.title || 'Extracted Questions from Audio Simulator',
                                description: data.description || 'Questions extracted from audio simulation creation',
                                extractedQuestions: formattedQuestions,
                                level: (data.level || 'B1') as any,
                                category: 'GENERAL' as any,
                                isActive: true
                            }
                        });
                    }
                } catch (error: any) {
                    logger.error('Failed to save extracted questions to QuestionBank', { error: error.message, userId });
                }
            }

            let voiceType: 'MALE' | 'FEMALE' = 'FEMALE';
            if (data.voicePreference) {
                const voicePref = String(data.voicePreference).toLowerCase();
                if (voicePref.includes('male') && !voicePref.includes('female')) {
                    voiceType = 'MALE';
                } else {
                    voiceType = 'FEMALE';
                }
            }

            const simulation = await prisma.voiceSimulation.create({
                data: {
                    userId: userId,
                    scheduledDate: new Date(),
                    status: 'SCHEDULED',
                    questionsData: {
                        ...data,
                        extractedQuestions: data.extractedQuestions || [],
                        sujets: data.sujets || [],
                        voicePreference: data.voicePreference || 'france_female_1'
                    },
                    duration: data.maxDuration || data.duration || 300,
                    voicePreference: voiceType
                }
            });

            return simulation;
        } catch (error) {
            logger.error('Failed to create audio simulation', { error });
            throw error;
        }
    }

    /**
     * Update audio simulation template
     */
    static async updateAudioSimulation(id: string, data: any) {
        try {
            const simulation = await prisma.voiceSimulation.update({
                where: { id },
                data: { questionsData: data, duration: data.duration, voicePreference: data.voicePreference }
            });
            return simulation;
        } catch (error) {
            logger.error('Failed to update audio simulation', { error });
            throw error;
        }
    }

    /**
     * Delete audio simulation template
     */
    static async deleteAudioSimulation(id: string) {
        try {
            await prisma.voiceSimulation.delete({ where: { id } });
        } catch (error) {
            logger.error('Failed to delete audio simulation', { error });
            throw error;
        }
    }

    /**
     * Get all immigration simulations with filtering
     */
    static async getImmigrationSimulations(filters: any) {
        try {
            const { page, limit, status, country, immigrationType, level, search } = filters;
            const skip = (page - 1) * limit;

            const where: any = {};
            if (status) where.status = status;
            if (country) where.country = { contains: country, mode: 'insensitive' };
            if (immigrationType) where.immigrationType = immigrationType;
            if (level) where.level = level;
            if (search) {
                where.OR = [
                    { country: { contains: search, mode: 'insensitive' } },
                    { immigrationType: { contains: search, mode: 'insensitive' } }
                ];
            }

            const [simulations, total] = await Promise.all([
                prisma.immigrationSimulation.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
                prisma.immigrationSimulation.count({ where })
            ]);

            return { simulations, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
        } catch (error) {
            logger.error('Failed to get immigration simulations', { error });
            throw error;
        }
    }

    /**
     * Get specific immigration simulation details
     */
    static async getImmigrationSimulation(id: string) {
        try {
            const simulation = await prisma.immigrationSimulation.findUnique({ where: { id } });
            if (!simulation) throw new Error('Immigration simulation not found');
            return simulation;
        } catch (error) {
            logger.error('Failed to get immigration simulation', { error });
            throw error;
        }
    }

    /**
     * Create new immigration simulation template
     */
    static async createImmigrationSimulation(data: any) {
        try {
            const simulation = await prisma.immigrationSimulation.create({
                data: {
                    userId: 'system',
                    country: data.country,
                    immigrationType: data.immigrationType,
                    level: data.level,
                    status: 'SCHEDULED',
                    personalInfo: JSON.stringify(data),
                    questions: JSON.stringify(data.questions),
                    responses: '{}',
                    duration: data.duration || 900
                }
            });
            return simulation;
        } catch (error) {
            logger.error('Failed to create immigration simulation', { error });
            throw error;
        }
    }

    /**
     * Update immigration simulation template
     */
    static async updateImmigrationSimulation(id: string, data: any) {
        try {
            const simulation = await prisma.immigrationSimulation.update({
                where: { id },
                data: {
                    country: data.country,
                    immigrationType: data.immigrationType,
                    level: data.level,
                    personalInfo: JSON.stringify(data),
                    questions: JSON.stringify(data.questions),
                    duration: data.duration
                }
            });
            return simulation;
        } catch (error) {
            logger.error('Failed to update immigration simulation', { error });
            throw error;
        }
    }

    /**
     * Delete immigration simulation template
     */
    static async deleteImmigrationSimulation(id: string) {
        try {
            await prisma.immigrationSimulation.delete({ where: { id } });
        } catch (error) {
            logger.error('Failed to delete immigration simulation', { error });
            throw error;
        }
    }
}
