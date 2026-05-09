import * as React from 'react';
import { Section, Text, Row, Column } from '@react-email/components';
import EmailLayout from './EmailLayout';

export interface ImmigrationReminderData {
    firstName: string;
    email: string;
    country: string;
    immigrationType: string;
    scheduledDate: Date;
    simulationId: string;
    userId: string;
}

export const ImmigrationSimulationReminderEmail = (data: ImmigrationReminderData) => {
    const scheduledDate = new Date(data.scheduledDate);
    const formattedDate = scheduledDate.toLocaleDateString('fr-FR', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
    const formattedTime = scheduledDate.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit'
    });

    return (
        <EmailLayout previewText="Rappel : Votre entrevue d'immigration débute bientôt">
            <Text className="m-0 text-3xl font-black text-textDark tracking-tight leading-tight mb-2">
                Rappel de Session
            </Text>
            <Text className="m-0 text-base text-textLight mb-8">
                Bonjour {data.firstName},
            </Text>

            <Text className="m-0 text-base text-textDark mb-6 leading-relaxed">
                Ceci est un rappel automatique. Votre simulation d'entrevue d'immigration est prévue pour bientôt.
            </Text>

            {/* Modern Detail Grid */}
            <Section className="border bg-[#F8FAFC] border-borderLight rounded-xl p-6 mb-8 w-full">
                <table className="w-full">
                    <tbody>
                        <tr>
                            <td className="w-1/3 py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textLight font-medium">Date</Text>
                            </td>
                            <td className="w-2/3 py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textDark font-bold">{formattedDate}</Text>
                            </td>
                        </tr>
                        <tr>
                            <td className="py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textLight font-medium">Heure</Text>
                            </td>
                            <td className="py-3 align-top border-b border-borderLight/60">
                                <Text className="m-0 text-sm text-textDark font-bold">{formattedTime}</Text>
                            </td>
                        </tr>
                        <tr>
                            <td className="py-3 align-top">
                                <Text className="m-0 text-sm text-textLight font-medium">Entrevue</Text>
                            </td>
                            <td className="py-3 align-top">
                                <Text className="m-0 text-sm text-textDark font-bold">
                                    {data.country} ({data.immigrationType})
                                </Text>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </Section>

            <Text className="m-0 font-bold text-textDark text-lg mb-4">
                Avant de commencer
            </Text>

            <Section className="mb-8">
                {[
                    'Assurez-vous que votre microphone fonctionne correctement.',
                    'Vérifiez la stabilité de votre connexion internet.',
                    'Installez-vous dans un espace calme et professionnel.',
                    'Conservez une attitude professionnelle tout au long de l\'échange.'
                ].map((item, index) => (
                    <Row key={index} className="mb-3">
                        <Column className="w-6 align-top">
                            <div className="w-1.5 h-1.5 bg-primary rounded-full mt-2" />
                        </Column>
                        <Column>
                            <Text className="m-0 text-sm text-textDark leading-relaxed">{item}</Text>
                        </Column>
                    </Row>
                ))}
            </Section>
        </EmailLayout>
    );
};

export default ImmigrationSimulationReminderEmail;
