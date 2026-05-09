import * as React from 'react';
import { Section, Text } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface ImmigrationCancellationData {
    firstName: string;
    email: string;
}

export const ImmigrationSimulationCancellationEmail = (data: ImmigrationCancellationData) => {
    return (
        <EmailLayout previewText="Confirmation d'annulation de votre entrevue">
            <Text className="m-0 text-3xl font-black text-textDark tracking-tight leading-tight mb-2">
                Annulation Confirmée
            </Text>
            <Text className="m-0 text-base text-textLight mb-8">
                Bonjour {data.firstName},
            </Text>

            <Text className="m-0 text-base text-textDark mb-6 leading-relaxed">
                Votre demande d'annulation pour la simulation d'entrevue d'immigration a bien été prise en compte.
            </Text>

            <Section className="border border-[#FECACA] bg-[#FEF2F2] rounded-xl p-6 mb-8 w-full">
                <Text className="m-0 text-sm text-[#B91C1C] font-semibold leading-relaxed">
                    La session programmée a été retirée de votre calendrier.
                    Si vous avez utilisé un crédit de simulation, il a été restauré avec succès sur votre compte.
                </Text>
            </Section>

            <Text className="m-0 text-base text-textDark mb-6 leading-relaxed">
                Nous espérons vous revoir très bientôt pour réserver une nouvelle session à une date qui vous convient mieux.
            </Text>
        </EmailLayout>
    );
};

export default ImmigrationSimulationCancellationEmail;
