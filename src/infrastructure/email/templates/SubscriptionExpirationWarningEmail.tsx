import React from 'react';
import { Section, Text, Button } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface SubscriptionExpirationWarningEmailProps {
    firstName: string;
    daysRemaining: number;
    planName?: string;
    renewalUrl: string;
}

export const SubscriptionExpirationWarningEmail: React.FC<SubscriptionExpirationWarningEmailProps> = ({
    firstName,
    daysRemaining,
    planName,
    renewalUrl,
}) => {
    const planText = planName ? ` de votre abonnement ${planName}` : ' de votre abonnement';
    const isExpiringToday = daysRemaining === 0;

    return (
        <EmailLayout previewText={`Expiration de votre abonnement dans ${daysRemaining} jour(s)`}>
            <Section className="mb-6">
                <Text className="text-gray-800 text-base mb-4">
                    Bonjour {firstName},
                </Text>

                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Votre abonnement à AURA Learning expire{' '}
                    {isExpiringToday ? (
                        <strong className="text-red-500">aujourd'hui</strong>
                    ) : (
                        <strong>dans {daysRemaining} jour{daysRemaining > 1 ? 's' : ''}</strong>
                    )}.
                </Text>

                <Text className="text-gray-800 text-base mb-6 leading-relaxed">
                    Pour continuer à profiter de tous nos cours et simulations d'examens (TCF/TEF/Immigration) sans interruption, pensez à renouveler{planText} dès maintenant.
                </Text>
            </Section>

            <Section className="text-center mb-8">
                <Button
                    href={renewalUrl}
                    className="bg-[#00B140] text-white font-bold px-6 py-4 rounded-md text-center inline-block w-full max-w-sm"
                >
                    Gérer mon abonnement
                </Button>
            </Section>

            <Section className="bg-[#f8fafc] border border-[#e2e8f0] p-4 rounded-md">
                <Text className="text-[#64748b] text-sm m-0 text-center">
                    Si vous avez déjà renouvelé votre abonnement, veuillez ignorer cet e-mail.
                </Text>
            </Section>
        </EmailLayout>
    );
};

export default SubscriptionExpirationWarningEmail;
