import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';
import { VapiClientWrapper } from './VapiClientWrapper';

export class VapiCallManager {
    private client: VapiClientWrapper;

    constructor(client: VapiClientWrapper) {
        this.client = client;
    }

    /**
     * Securely starts a web call.
     * Fixes the "Security" issue by creating transient call records
     */
    public async startWebCall(
        simulationId: string,
        assistantId: string,
        simulationType: 'voice' | 'immigration',
        userId?: string
    ) {
        logger.info(`[VapiCallManager] Starting ${simulationType} call for simulation ${simulationId}`);

        // Create a record in VapiCall for tracking
        const callRecord = await prisma.vapiCall.create({
            data: {
                callId: `pending_${simulationId}_${Date.now()}`,
                status: 'queued',
                type: 'webCall',
                updatedAt: new Date()
            }
        });

        return {
            callId: callRecord.callId,
            assistantId: assistantId,
            simulationId,
            simulationType
        };
    }

    public async trackWebCall(data: {
        vapiCallId: string;
        assistantId: string;
        simulationId?: string;
        simulationType?: 'voice' | 'immigration';
        userId?: string;
    }) {
        // Upsert the call record with the actual VAPI call ID
        await prisma.vapiCall.upsert({
            where: { callId: data.vapiCallId },
            update: {
                status: 'in-progress',
                updatedAt: new Date()
            },
            create: {
                callId: data.vapiCallId,
                status: 'in-progress',
                type: 'webCall',
                updatedAt: new Date()
            }
        });

        // Link simulation to the call session - MATCHING SCHEMA
        await prisma.vapiActiveSession.create({
            data: {
                callId: data.vapiCallId,
                voiceSimulationId: data.simulationId, // Schema uses voiceSimulationId
                userId: data.userId,
                status: 'ACTIVE',
                metadata: {
                    simulationType: data.simulationType,
                    assistantId: data.assistantId
                }
            }
        });

        return { success: true };
    }

    public async endCall(callId: string) {
        return this.client.post(`/call/${callId}/end`);
    }
}
