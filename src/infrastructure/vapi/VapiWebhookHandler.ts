import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';

export class VapiWebhookHandler {
    /**
     * Processes all incoming VAPI webhooks.
     * Fixes the "Time Tracking" issue by rigorously parsing canonical 
     * duration fields from the end-of-call-report.
     */
    public static async handleWebhook(payload: any) {
        const { message } = payload;
        const type = message?.type || payload?.type;
        const call = message?.call || payload?.call;
        const callId = call?.id || payload?.callId;

        if (!callId) {
            logger.warn('[VapiWebhook] Received webhook without callId', { type });
            return { success: true };
        }

        try {
            switch (type) {
                case 'status-update':
                    await this.handleStatusUpdate(callId, message?.status, call);
                    break;
                case 'transcript':
                    await this.handleTranscript(callId, message?.transcript, message?.role);
                    break;
                case 'end-of-call-report':
                    await this.handleEndOfCall(callId, message);
                    break;
                default:
                    logger.info(`[VapiWebhook] Unhandled event type: ${type}`);
            }
        } catch (error) {
            logger.error(`[VapiWebhook] Error processing ${type} for ${callId}`, error);
        }

        return { success: true };
    }

    private static async handleStatusUpdate(callId: string, status: string, callData: any) {
        const data: any = {
            status: status || 'unknown',
            updatedAt: new Date()
        };

        if (callData?.startedAt) data.startedAt = new Date(callData.startedAt);
        if (callData?.endedAt) data.endedAt = new Date(callData.endedAt);

        await prisma.vapiCall.updateMany({
            where: { callId },
            data
        });
    }

    private static async handleTranscript(callId: string, transcript: string, role: string) {
        if (!transcript) return;

        await prisma.vapiTranscript.create({
            data: {
                callId,
                transcript,
                language: role || 'user',
                confidence: 1.0
            }
        });
    }

    private static async handleEndOfCall(callId: string, message: any) {
        const { call, analysis, endedReason, transcript } = message;

        // CRITICAL: Extract high-fidelity duration and timestamps
        const startedAt = call?.startedAt ? new Date(call.startedAt) : undefined;
        const endedAt = call?.endedAt ? new Date(call.endedAt) : new Date();
        const duration = call?.duration || 0;

        logger.info(`[VapiWebhook] Finalizing call ${callId}`, { duration, endedReason });

        // ── 3-STEP CALL ID FALLBACK (fixes the "Call ID Black Hole") ──────────────
        // VAPI sends the REAL callId in the webhook. If the frontend used a placeholder
        // (web-call-... or pending_...) and never called /update-call-id, we must reconcile.
        let resolvedViaFallback = false;

        // Step 1: Normal path — try to update by matching callId directly
        const directUpdate = await prisma.vapiCall.updateMany({
            where: { callId },
            data: {
                status: 'ended', startedAt, endedAt, duration,
                transcriptUrl: transcript || call?.transcript,
                metadata: analysis ? (typeof analysis === 'string' ? JSON.parse(analysis) : analysis) : undefined,
                updatedAt: new Date()
            }
        });

        if (directUpdate.count === 0) {
            // Step 2: Search vapiActiveSession by this simulation's metadata
            const activeSession = await prisma.vapiActiveSession.findFirst({
                where: {
                    AND: [
                        { status: 'ACTIVE' },
                        // The session may have a placeholder callId starting with 'pending_' or 'web-call-'
                        {
                            OR: [
                                { callId: { startsWith: 'pending_' } },
                                { callId: { startsWith: 'web-call-' } }
                            ]
                        }
                    ]
                },
                orderBy: { createdAt: 'desc' }
            });

            if (activeSession) {
                logger.warn(`[VapiWebhook] FALLBACK STEP 2: Found active session via vapiActiveSession. Reconciling callId ${activeSession.callId} → ${callId}`, { simulationId: activeSession.voiceSimulationId });
                resolvedViaFallback = true;

                // Update the vapiCall record with the placeholder callId to use the real one
                await prisma.vapiCall.updateMany({
                    where: { callId: activeSession.callId },
                    data: { callId, status: 'ended', startedAt, endedAt, duration, updatedAt: new Date() }
                });

                // Update the linked voice simulation with the real callId
                if (activeSession.voiceSimulationId) {
                    await prisma.voiceSimulation.updateMany({
                        where: { id: activeSession.voiceSimulationId },
                        data: { vapiCallId: callId } as any
                    });
                }
            } else {
                // Step 3: Last resort — find ACTIVE simulation created in last 2 hours
                const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
                const recentVoice = await prisma.voiceSimulation.findFirst({
                    where: { status: 'ACTIVE', createdAt: { gte: twoHoursAgo } },
                    orderBy: { createdAt: 'desc' }
                });

                if (recentVoice) {
                    logger.warn(`[VapiWebhook] FALLBACK STEP 3: Last-resort match on VoiceSimulation ${recentVoice.id}. This indicates update-call-id was never called.`, { callId });
                    resolvedViaFallback = true;
                    await prisma.voiceSimulation.update({
                        where: { id: recentVoice.id },
                        data: { vapiCallId: callId } as any
                    });
                } else {
                    // Try immigration simulation as last resort
                    const recentImm = await prisma.immigrationSimulation.findFirst({
                        where: { status: 'IN_PROGRESS', createdAt: { gte: twoHoursAgo } },
                        orderBy: { createdAt: 'desc' }
                    });
                    if (recentImm) {
                        logger.warn(`[VapiWebhook] FALLBACK STEP 3: Last-resort match on ImmigrationSimulation ${recentImm.id}.`, { callId });
                        resolvedViaFallback = true;
                        await prisma.immigrationSimulation.update({
                            where: { id: recentImm.id },
                            data: { vapiSessionId: callId } as any
                        });
                    } else {
                        logger.error(`[VapiWebhook] All 3 fallback steps failed for callId ${callId}. Transcription data may be lost.`, { callId });
                    }
                }
            }
        }

        if (resolvedViaFallback) {
            logger.warn(`[VapiWebhook] MONITOR: Call ID fallback triggered — check update-call-id flow from frontend.`, { callId });
        }
        // ─────────────────────────────────────────────────────────────────────────

        // Clean up active session
        await prisma.vapiActiveSession.deleteMany({ where: { callId } });
        // Also clean up any placeholder sessions that might still exist
        await prisma.vapiActiveSession.deleteMany({
            where: { callId: { startsWith: 'pending_' } }
        });
    }
}
